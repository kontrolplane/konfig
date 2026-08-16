package main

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

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/handlers"
	"github.com/kontrolplane/konfig/pkg/middlewares"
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
func (cp *Controlplane) planRef(w http.ResponseWriter, r *http.Request) {

	organisationId := middlewares.GetOrganisationIdentifier(r.Context())
	if organisationId == uuid.Nil {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	var request struct {
		Ref string `json:"ref"`
	}
	json.NewDecoder(r.Body).Decode(&request)
	if request.Ref == "" {
		http.Error(w, "plan needs a ref (a branch, tag or sha)", http.StatusBadRequest)
		return
	}

	source, err := queries.GetGitSource(cp.authDB, organisationId)
	if err != nil {
		http.Error(w, "no git source configured", http.StatusNotFound)
		return
	}

	lock, _ := cp.planLocks.LoadOrStore(organisationId, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()

	manifest, sha, err := cp.manifestAtRef(source, request.Ref)
	if err != nil {
		// A ref that will not parse is the most useful possible plan result, so
		// it is reported as one rather than as a server error.
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	agents, err := cp.storage.ListAgents()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	report := planReport{Ref: request.Ref, Sha: sha, Agents: []planAgent{}}

	for _, agent := range agents {
		if agent.OrganisationId != organisationId {
			continue
		}
		report.Matched++

		planned := cp.planForAgent(agent, manifest)
		if planned.Error != "" {
			// Counted separately from a difference: "we cannot tell" is not the
			// same answer as "nothing changes", and a gate should not read it as
			// one.
			report.NoBaseline++
			report.Agents = append(report.Agents, planned)
			continue
		}
		if len(planned.Changes) == 0 {
			continue
		}
		report.Changed++
		report.Agents = append(report.Agents, planned)
	}

	// Agents with the most to do first; a plan is read from the top.
	sort.SliceStable(report.Agents, func(i, j int) bool {
		return len(report.Agents[i].Changes) > len(report.Agents[j].Changes)
	})

	handlers.JSON(w, http.StatusOK, report)
}

// planForAgent renders one agent's would-be state and diffs it against the last
// state dispatched to it.
func (cp *Controlplane) planForAgent(agent *types.Agent, manifest config.Manifest) planAgent {

	planned := planAgent{AgentId: agent.Id, Changes: []planResource{}}

	// The same render a converge does, with the manifest standing in for the
	// database.
	modules := map[string]types.Module{}
	for _, module := range manifest.Modules {
		modules[module.Name] = module
	}

	vars := cp.planVars(agent, manifest.Values)
	sources := profileStates(agent, manifest.Profiles, vars, func(name string) (types.Module, error) {
		module, ok := modules[name]
		if !ok {
			return types.Module{}, fmt.Errorf("the ref declares no module %q", name)
		}
		return module, nil
	})

	// A manual per-agent apply is not part of a ref, so it is deliberately left
	// out: a plan answers "what would this commit change", and an operator's
	// override is not in the commit.
	next := mergeStates(sources)

	current, known := cp.getLastDispatched(agent.Id)
	if !known {
		// The agent has never been converged, so there is no baseline. Reported
		// rather than shown as "everything is added", which would be true but
		// would drown the ref's actual change in a newly enrolled host's entire
		// state - and would make a gate fire on enrolment rather than on a
		// config change.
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
func (cp *Controlplane) planVars(agent *types.Agent, values []types.Value) map[string]any {

	vars := map[string]any{"agent_id": agent.Id, "name": agent.Name}
	for key, value := range agent.Facts {
		vars[key] = value
	}

	merged := map[string]string{}
	hasSecret := false

	// Priority order, lowest first, so the highest wins - the same rule valueFor
	// applies to the database's values.
	ordered := append([]types.Value{}, values...)
	sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].Priority < ordered[j].Priority })
	for _, value := range ordered {
		if !targeting.Matches(agent.Facts, value.Selector) {
			continue
		}
		for key, item := range value.Data {
			merged[key] = item
			if isSecretMarker(item) {
				hasSecret = true
			}
		}
	}

	if hasSecret {
		cp.revealSecrets(agent, merged)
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
func resourceBodies(state types.DesiredState) map[string]string {

	bodies := map[string]string{}
	add := func(id string, resource any) {
		encoded, err := json.Marshal(resource)
		if err != nil {
			return
		}
		bodies[id] = string(encoded)
	}

	for _, r := range state.Files {
		add(r.Id(), r)
	}
	for _, r := range state.Packages {
		add(r.Id(), r)
	}
	for _, r := range state.Services {
		add(r.Id(), r)
	}
	for _, r := range state.Commands {
		add(r.Id(), r)
	}
	for _, r := range state.Users {
		add(r.Id(), r)
	}
	for _, r := range state.Groups {
		add(r.Id(), r)
	}
	for _, r := range state.Crons {
		add(r.Id(), r)
	}
	for _, r := range state.Gits {
		add(r.Id(), r)
	}
	for _, r := range state.Archives {
		add(r.Id(), r)
	}
	for _, r := range state.Sysctls {
		add(r.Id(), r)
	}
	for _, r := range state.Mounts {
		add(r.Id(), r)
	}
	for _, r := range state.KernelModules {
		add(r.Id(), r)
	}
	for _, r := range state.Lines {
		add(r.Id(), r)
	}
	for _, r := range state.Blocks {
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
func (cp *Controlplane) manifestAtRef(source types.GitSource, ref string) (config.Manifest, string, error) {

	dir, err := os.MkdirTemp("", "konfig-plan-")
	if err != nil {
		return config.Manifest{}, "", err
	}
	defer os.RemoveAll(dir)

	ctx, cancel := context.WithTimeout(context.Background(), cloneTimeout)
	defer cancel()

	token, err := cp.cloneCredential(source)
	if err != nil {
		return config.Manifest{}, "", err
	}

	// A full clone rather than the sync loop's --depth 1: a plan's ref is often a
	// pull request's head sha, which a shallow clone of the tracked branch would
	// not contain.
	clone := exec.CommandContext(ctx, "git", "clone", source.Repo, dir)
	clone.WaitDelay = 10 * time.Second
	if token != "" {
		clone.Env = append(os.Environ(), gitAuthHeaderEnv(token)...)
	}
	if output, err := clone.CombinedOutput(); err != nil {
		return config.Manifest{}, "", fmt.Errorf("git clone: %s", redactToken(strings.TrimSpace(string(output)), token))
	}

	checkout := exec.CommandContext(ctx, "git", "-C", dir, "checkout", "--detach", ref)
	if output, err := checkout.CombinedOutput(); err != nil {
		// Almost always a ref that does not exist, which reads better as the
		// checkout error than as a lookup this would have to do separately.
		return config.Manifest{}, "", fmt.Errorf("git checkout %s: %s", ref, redactToken(strings.TrimSpace(string(output)), token))
	}

	sha, err := gitHeadSha(dir)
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
