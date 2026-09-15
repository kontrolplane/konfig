package controlplane

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/controlplane/githubapp"
	"github.com/kontrolplane/konfig/internal/controlplane/gitsync"
	"github.com/kontrolplane/konfig/internal/controlplane/orgsecrets"
	"github.com/kontrolplane/konfig/internal/controlplane/render"
	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/handlers"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/targeting"
	"github.com/kontrolplane/konfig/pkg/types"
)

// A whole-repo plan: what a ref would do to the fleet, before it merges.
//
// `konfig test --profile` previews what the controlplane **already has**, so the
// version in an open pull request was invisible until it merged - there was no
// `terraform plan` for a fleet. This clones a ref, renders each agent's would-be
// state through the *same* code a converge uses (`profileStates`, which is why
// that was extracted rather than reimplemented here), and diffs it against the
// state already dispatched to that agent.
//
// No agent round-trip. The controlplane persists the last state it sent each
// host (`dispatched_state`, migration 0004), so the file/package/service deltas
// are computable centrally - which is what makes this fast enough to run on
// every pull request rather than only before a release.
//
// A plan reports resource names and nothing else - no content, no diff bodies,
// no rendered values. That is what lets it resolve secrets while remaining safe
// to paste into a pull request, and resolving them is not optional: the baseline
// was rendered with secrets open (it is what the agent was actually sent), so a
// plan that left them sealed would report a phantom change on every file that
// interpolates one. Both sides are rendered the same way and only the resource
// id crosses the wire, so "file.app_config changed" is as much as a reader ever
// learns.

// planResource is one resource's difference between the ref and what is live.
type planResource struct {
	// Id is "<kind>.<name>".
	Id string `json:"id"`
	// Action is added, removed or changed.
	Action string `json:"action"`
}

// planAgent is one agent's plan.
type planAgent struct {
	AgentId   string         `json:"agent_id"`
	Changes   []planResource `json:"changes"`
	Unchanged int            `json:"unchanged"`
	// Error is set when this agent's state could not be rendered from the ref,
	// which is itself a finding: the ref would fail to converge here.
	Error string `json:"error,omitempty"`
}

type planReport struct {
	Ref string `json:"ref"`
	Sha string `json:"sha"`
	// Agents with a difference come first; agents with none are counted.
	Agents     []planAgent `json:"agents"`
	Matched    int         `json:"matched"`
	Changed    int         `json:"changed"`
	NoBaseline int         `json:"no_baseline"`
}

// planRef clones the organisation's git source at a ref and plans it.
// A ref that will not parse is the most useful possible plan result, so it is
// reported as one rather than as a server error. Agents that could not be
// planned are counted separately from agents that differ: "we cannot tell" is
// not the same answer as "nothing changes", and a gate should not read it as
// one. Agents with the most to do sort first, since a plan is read from the
// top.
func (cp *Controlplane) planRef(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	var request struct {
		Ref string `json:"ref"`
	}
	// The decode error was discarded, so a malformed body reported "plan needs a
	// ref" - which sends whoever wrote the request looking for a missing field
	// that is right there in what they sent.
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		http.Error(w, "could not read the request: "+err.Error(), http.StatusBadRequest)
		return
	}
	if request.Ref == "" {
		http.Error(w, "plan needs a ref (a branch, tag or sha)", http.StatusBadRequest)
		return
	}

	source, err := queries.GetGitSource(r.Context(), cp.authDB, organisationId)
	if err != nil {
		http.Error(w, "no git source configured", http.StatusNotFound)
		return
	}

	lock, _ := cp.planLocks.LoadOrStore(organisationId, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()

	manifest, sha, err := cp.manifestAtRef(r.Context(), source, request.Ref)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// Scoped in SQL rather than filtered in Go.
	//
	// ListAgents reads every tenant's agents, each with its full facts blob, to
	// render a handful - so the cost and the row exposure both scaled with the
	// size of the deployment rather than with the caller's fleet. scoping.go
	// documents this exact anti-pattern and provides the scoped lister that the
	// converge and profile paths already use.
	agents, err := cp.storage.ListAgentsByOrganisation(r.Context(), organisationId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	report := planReport{Ref: request.Ref, Sha: sha, Agents: []planAgent{}}
	report.Matched = len(agents)

	// Rendered in parallel, bounded like the drift sweep.
	//
	// A plan renders every host through the same code path a converge uses, and
	// it did so one host at a time on one goroutine while holding the
	// organisation's plan lock - so a thousand-host fleet spent the whole of a
	// pull-request gate's budget in a loop whose body is independent per agent,
	// with every other plan for that organisation queued behind it.
	planned := make([]planAgent, len(agents))
	var rendering sync.WaitGroup
	// defaultDriftWorkers rather than driftWorkerCount(): the two bounds happen
	// to be the same number and are not the same decision, so a fleet that
	// widened its drift sweep should not also widen every pull-request plan.
	slots := make(chan struct{}, defaultDriftWorkers)

	for index, agent := range agents {
		rendering.Add(1)
		slots <- struct{}{}
		go func() {
			defer rendering.Done()
			defer func() { <-slots }()
			// Per agent rather than per worker: one host's render must not take
			// the plan with it.
			defer panics.Guard("plan for " + agent.Id)
			planned[index] = cp.planForAgent(r.Context(), agent, manifest)
		}()
	}
	rendering.Wait()

	// Tallied afterwards, in agent order, so the counts do not depend on which
	// goroutine finished first.
	for _, result := range planned {
		switch {
		case result.Error != "":
			report.NoBaseline++
			report.Agents = append(report.Agents, result)
		case len(result.Changes) == 0:
		default:
			report.Changed++
			report.Agents = append(report.Agents, result)
		}
	}

	sort.SliceStable(report.Agents, func(i, j int) bool {
		return len(report.Agents[i].Changes) > len(report.Agents[j].Changes)
	})

	handlers.JSON(w, http.StatusOK, report)
}

// planForAgent renders one agent's would-be state and diffs it against the last
// state dispatched to it.
// It runs the same render a converge does, with the manifest standing in for
// the database. A manual per-agent apply is deliberately left out: a plan
// answers what this commit would change, and an operator's override is not in
// the commit. An agent that has never converged has no baseline, which is
// reported rather than shown as "everything is added" - true, but it would
// drown the ref's actual change in a newly enrolled host's entire state, and
// make a gate fire on enrolment rather than on a config change.
func (cp *Controlplane) planForAgent(ctx context.Context, agent *types.Agent, manifest config.Manifest) planAgent {

	planned := planAgent{AgentId: agent.Id, Changes: []planResource{}}

	modules := map[string]types.Module{}
	for _, module := range manifest.Modules {
		modules[module.Name] = module
	}

	vars := cp.planVars(ctx, agent, manifest.Values)
	sources := render.ProfileStates(agent, manifest.Profiles, vars, func(name string) (types.Module, error) {
		module, ok := modules[name]
		if !ok {
			return types.Module{}, fmt.Errorf("the ref declares no module %q", name)
		}
		return module, nil
	})

	next := render.Merge(sources)

	current, known := cp.dispatched.get(agent.Id)
	if !known {
		planned.Error = "never converged, so there is no baseline to compare this ref against"
		return planned
	}

	planned.Changes, planned.Unchanged = diffStates(current, next)
	return planned
}

// planVars is templateVars for a manifest instead of the database: the agent's
// facts plus the values the ref declares that match it.
//
// Secrets are resolved, for the same reason the dispatch path resolves them. The
// baseline this is diffed against is the state the agent was actually sent, with
// its secrets already open; comparing that to a sealed render would mark every
// file interpolating a secret as changed, on every agent, forever. The resolved
// plaintext never leaves this function - diffStates reduces it to a resource id
// and a verb.
// Values must arrive in priority order, lowest first, so the last write wins -
// the same rule valueFor applies to the database's values, where the ORDER BY
// provides it. ParseManifest sorts for this caller, which is where the ordering
// belongs: it is a property of the manifest, and sorting here meant copying and
// re-sorting an identical slice once per agent.
func (cp *Controlplane) planVars(ctx context.Context, agent *types.Agent, values []types.Value) map[string]any {

	vars := map[string]any{"agent_id": agent.Id, "name": agent.Name}
	for key, value := range agent.Facts {
		vars[key] = value
	}

	merged := map[string]string{}
	hasSecret := false

	for _, value := range values {
		if !targeting.Matches(agent.Facts, value.Selector) {
			continue
		}
		for key, item := range value.Data {
			merged[key] = item
			if orgsecrets.IsMarker(item) {
				hasSecret = true
			}
		}
	}

	if hasSecret {
		cp.resolver().Reveal(ctx, agent, merged)
	}

	vars["value"] = merged
	return vars
}

// diffStates compares two desired states by resource id, returning what would
// change and how many resources would not.
//
// By id and content: a resource present in both but differing is "changed",
// which is the answer a reader wants. The comparison is on the marshalled
// resource, so any field difference counts without this needing to know the
// fields - a new resource kind is covered the day it is added.
func diffStates(current, next types.DesiredState) ([]planResource, int) {

	before := resourceBodies(current)
	after := resourceBodies(next)

	changes := []planResource{}
	unchanged := 0

	for id, body := range after {
		previous, existed := before[id]
		switch {
		case !existed:
			changes = append(changes, planResource{Id: id, Action: "added"})
		case previous != body:
			changes = append(changes, planResource{Id: id, Action: "changed"})
		default:
			unchanged++
		}
	}
	for id := range before {
		if _, still := after[id]; !still {
			changes = append(changes, planResource{Id: id, Action: "removed"})
		}
	}

	sort.Slice(changes, func(i, j int) bool { return changes[i].Id < changes[j].Id })
	return changes, unchanged
}

// resourceBodies renders every resource in a state as id -> marshalled content.
// It walks every registered kind, so a kind added to the registry is in the plan
// the day it exists rather than the day someone remembers this function. The
// reflection test over DesiredState guards the other direction: a field added
// to the state without a registration fails there.
func resourceBodies(state types.DesiredState) map[string]string {

	bodies := map[string]string{}
	add := func(id string, resource any) {
		encoded, err := json.Marshal(resource)
		if err != nil {
			return
		}
		bodies[id] = string(encoded)
	}

	for _, r := range state.Resources() {
		add(r.Id(), r)
	}
	for _, r := range state.Beacons {
		add("beacon."+r.Name, r)
	}
	return bodies
}

// manifestAtRef clones the org's repo at a ref and parses its manifest, without
// touching the organisation's stored configuration: a plan reads, it never
// reconciles.
// It takes a full clone rather than the sync loop's --depth 1: a plan's ref is
// often a pull request's head sha, which a shallow clone of the tracked branch
// would not contain. A failure to resolve is almost always a ref that does not
// exist, which reads better as the checkout error than as a separate lookup.
func (cp *Controlplane) manifestAtRef(parent context.Context, source types.GitSource, ref string) (config.Manifest, string, error) {

	dir, err := os.MkdirTemp("", "konfig-plan-")
	if err != nil {
		return config.Manifest{}, "", err
	}
	defer os.RemoveAll(dir)

	// The request's context, not a fresh background one.
	//
	// A plan is usually run by CI, and CI gives up. With context.Background the
	// clone ran to completion long after the only caller had disconnected, and
	// because the handler holds the organisation's plan lock across this, the
	// next plan queued behind a clone nobody was waiting for. The timeout is
	// still here: it bounds a caller who waits forever.
	ctx, cancel := context.WithTimeout(parent, gitsync.CloneTimeout)
	defer cancel()

	token, err := cp.gitsync.CloneCredential(ctx, source)
	if err != nil {
		return config.Manifest{}, "", err
	}

	clone := exec.CommandContext(ctx, "git", "clone", source.Repo, dir)
	clone.WaitDelay = 10 * time.Second
	if token != "" {
		clone.Env = append(os.Environ(), githubapp.AuthHeaderEnv(token)...)
	}
	if output, err := clone.CombinedOutput(); err != nil {
		return config.Manifest{}, "", fmt.Errorf("git clone: %s", githubapp.RedactToken(strings.TrimSpace(string(output)), token))
	}

	checkout := exec.CommandContext(ctx, "git", "-C", dir, "checkout", "--detach", ref)
	if output, err := checkout.CombinedOutput(); err != nil {
		return config.Manifest{}, "", fmt.Errorf("git checkout %s: %s", ref, githubapp.RedactToken(strings.TrimSpace(string(output)), token))
	}

	sha, err := gitsync.HeadSha(dir)
	if err != nil {
		return config.Manifest{}, "", err
	}

	manifest, found, err := config.ParseManifest(dir)
	if err != nil {
		return config.Manifest{}, sha, fmt.Errorf("parsing %s at %s: %w", config.ManifestFile, ref, err)
	}
	if !found {
		return config.Manifest{}, sha, fmt.Errorf("%s declares no %s", ref, config.ManifestFile)
	}
	return manifest, sha, nil
}
