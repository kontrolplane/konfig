// Package render works out what one host should be running.
//
// Every path that needs a host's desired state comes through here - an agent
// converging, an ssh_host converging, a plan against a branch nobody has merged,
// the drift sweep - and that is the point. Two renderers would drift, and the
// symptom would not be an error: it would be a host quietly converging to
// something slightly different depending on which code path asked.
//
// What it produces is not just the state but where each resource came from. A
// resource can be declared by any of several profiles or pushed manually, later
// sources win, and "why is this file here" is a question the console has to be
// able to answer - so Provenance travels alongside the merged state rather than
// being reconstructed afterwards.
//
// The sweep cache is here for the same reason. It caches an organisation's
// profiles and values for the length of a drift sweep, so a thousand agents in
// one organisation read its configuration once rather than a thousand times;
// caching the *inputs to rendering* belongs with the renderer, and any config
// write invalidates it so a converge that follows a git sync reads what the sync
// wrote.
package render

import (
	"context"
	"database/sql"
	"log/slog"
	"strings"
	"sync"
	"text/template"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/controlplane/orgsecrets"
	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/targeting"
	"github.com/kontrolplane/konfig/pkg/types"
)

// ManualState is the desired state pushed to one agent directly, outside any
// profile (`konfig apply -f`). The controlplane's store satisfies this.
type ManualState interface {
	GetDesiredState(ctx context.Context, agentId string) (types.DesiredState, error)
}

// Secrets opens the markers a value can carry. Only used when rendering for
// dispatch: a plan never reveals, which is what makes a plan safe to run against
// a branch and paste into a pull request.
type Secrets interface {
	Reveal(ctx context.Context, agent *types.Agent, merged map[string]string)
}

// Renderer turns an agent into the state it should converge to.
type Renderer struct {
	db      *sql.DB
	manual  ManualState
	secrets Secrets

	// cache holds the current drift sweep's per-organisation profiles and values,
	// or nil outside a sweep.
	cacheMu sync.RWMutex
	cache   *configCache
	// sweeps counts the BeginSweep calls currently in flight, so overlapping
	// fleet-wide operations share one cache instead of dropping each other's.
	sweeps int
}

// New returns a Renderer. A nil db means no organisation configuration is
// readable, so only manually pushed state renders.
func New(db *sql.DB, manual ManualState, secrets Secrets) *Renderer {
	return &Renderer{db: db, manual: manual, secrets: secrets}
}

// Source is one layer of an agent's effective desired state, tagged with
// the origin (manual apply / profile / module) that produced it. Layers are
// ordered lowest priority first.
type Source struct {
	Origin types.ResourceSource
	State  types.DesiredState
}

// DesiredState is the effective desired state for an agent: every
// organisation profile whose selector matches the agent's facts (rendered with
// those facts), merged in priority order, with the per-agent manual apply
// layered last so it wins a conflict.
func (r *Renderer) DesiredState(ctx context.Context, agent *types.Agent) types.DesiredState {
	return r.DesiredStateMode(ctx, agent, true)
}

// DesiredStateMode computes an agent's effective state, revealing (dispatch)
// or leaving sealed (display) its secret values. DesiredState is the
// reveal=true dispatch path; the state API uses reveal=false.
func (r *Renderer) DesiredStateMode(ctx context.Context, agent *types.Agent, reveal bool) types.DesiredState {
	return Merge(r.Ordered(ctx, agent, reveal))
}

// Ordered returns the layers that make up an agent's effective desired
// state, lowest priority first: matching profiles (and the modules they
// include) followed by the per-agent manual apply, which therefore wins a
// conflict. Both DesiredState and the state API derive from this so the
// merged state and its per-resource attribution never drift apart.
func (r *Renderer) Ordered(ctx context.Context, agent *types.Agent, reveal bool) []Source {

	ordered := []Source{}

	if r.db != nil && agent.OrganisationId != uuid.Nil {
		ordered = append(ordered, r.MatchedProfileStates(ctx, agent, reveal)...)
	}

	manual, err := r.manual.GetDesiredState(ctx, agent.Id)
	if err != nil {
		slog.Error("failed to load manual desired state for agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
	} else {
		ordered = append(ordered, Source{Origin: types.ResourceSource{Origin: "manual"}, State: manual})
	}

	return ordered
}

// matchedProfileStates renders each matching profile's document (and its
// included modules) into desired-state layers, in the organisation's priority
// order, each tagged with its source.
func (r *Renderer) MatchedProfileStates(ctx context.Context, agent *types.Agent, reveal bool) []Source {

	profiles, err := r.Profiles(ctx, agent.OrganisationId)
	if err != nil {
		slog.Error("failed to load profiles for agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
		return nil
	}

	return ProfileStates(agent, profiles, r.Vars(ctx, agent, reveal), func(name string) (types.Module, error) {
		return r.ModuleByName(ctx, agent.OrganisationId, name)
	})
}

// ProfileStates is the render itself, with its inputs passed in rather than
// fetched: which profiles, what variables, and how to resolve a module by name.
//
// Extracted so a **plan** can render an agent's would-be state from a manifest
// at some ref using this exact code, rather than a second implementation that
// would drift from the real converge - the same reason the console's selector
// mirror is pinned to `pkg/targeting` by a shared fixture. The controlplane's
// own path passes the database; a plan passes a parsed manifest.
// Included modules are expanded first and the profile's own document is applied
// last, so it can override what a module produced.
func ProfileStates(
	agent *types.Agent,
	profiles []types.Profile,
	vars map[string]any,
	moduleByName func(string) (types.Module, error),
) []Source {

	sources := []Source{}
	for _, profile := range profiles {
		if !targeting.Matches(agent.Facts, profile.Selector) {
			continue
		}

		for _, include := range profile.Includes {
			state, moduleId, err := renderInclude(include, vars, moduleByName)
			if err != nil {
				slog.Error("profile include failed for agent", slog.Any("profile_id", profile.Id), slog.String("module", include.Module), slog.String("agent_id", agent.Id), slog.Any("error", err))
				continue
			}
			sources = append(sources, Source{
				Origin: types.ResourceSource{
					Origin:      "module",
					ProfileId:   profile.Id.String(),
					ProfileName: profile.Name,
					ModuleId:    moduleId,
					ModuleName:  include.Module,
				},
				State: state,
			})
		}

		state, err := config.Parse([]byte(profile.Document), vars)
		if err != nil {
			slog.Error("profile failed to render for agent", slog.Any("profile_id", profile.Id), slog.String("agent_id", agent.Id), slog.Any("error", err))
			continue
		}
		sources = append(sources, Source{
			Origin: types.ResourceSource{
				Origin:      "profile",
				ProfileId:   profile.Id.String(),
				ProfileName: profile.Name,
			},
			State: state,
		})
	}

	return sources
}

// renderInclude resolves a module by name and renders it with the agent's
// template context plus a `params` map of the include's arguments (module
// defaults filled in where the include omits them).
// The resolved module's id is returned alongside the state so the caller can
// attribute the produced resources back to the module.
func renderInclude(
	include types.Include,
	baseVars map[string]any,
	moduleByName func(string) (types.Module, error),
) (types.DesiredState, string, error) {

	module, err := moduleByName(include.Module)
	if err != nil {
		return types.DesiredState{}, "", err
	}

	params := map[string]string{}
	for _, parameter := range module.Parameters {
		params[parameter.Name] = parameter.Value()
	}
	for key, value := range include.Args {
		params[key] = value
	}

	vars := map[string]any{}
	for key, value := range baseVars {
		vars[key] = value
	}
	vars["params"] = params

	state, err := config.Parse([]byte(module.Document), vars)
	return state, module.Id.String(), err
}

// Merge flattens ordered layers into the effective desired state.
func Merge(sources []Source) types.DesiredState {
	states := make([]types.DesiredState, len(sources))
	for i, source := range sources {
		states[i] = source.State
	}
	return targeting.Merge(states)
}

// Provenance maps each resource id to the layer that last set it: the same
// last-wins rule targeting.Merge applies, so the attribution shown in the UI
// matches what actually converges.
func Provenance(sources []Source) map[string]types.ResourceSource {
	provenance := map[string]types.ResourceSource{}
	for _, source := range sources {
		for _, id := range source.State.ResourceIds() {
			provenance[id] = source.Origin
		}
	}
	return provenance
}

// Vars is the variable context for an agent's HCL documents: its facts plus its id
// and name, and the merged `value` data targeted at it.
func (r *Renderer) Vars(ctx context.Context, agent *types.Agent, reveal bool) map[string]any {

	vars := map[string]any{
		"agent_id": agent.Id,
		"name":     agent.Name,
	}

	for key, value := range agent.Facts {
		vars[key] = value
	}

	vars["value"] = r.Values(ctx, agent, reveal)

	return vars
}

// Values merges the data of every value whose selector matches the agent,
// lowest priority first so higher priority wins a key conflict. Secret markers,
// a sealed ENC[...] value or an env://NAME / file://PATH reference, are resolved
// only when reveal is true (the dispatch path); on the display path they are
// left as their marker, so the API never renders a secret's plaintext into a
// returned document.
func (r *Renderer) Values(ctx context.Context, agent *types.Agent, reveal bool) map[string]string {

	merged := map[string]string{}

	if r.db == nil || agent.OrganisationId == uuid.Nil {
		return merged
	}

	values, err := r.ConfigValues(ctx, agent.OrganisationId)
	if err != nil {
		slog.Error("failed to load values for agent", slog.String("agent_id", agent.Id), slog.Any("error", err))
		return merged
	}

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

	if reveal && hasSecret {
		r.reveal(ctx, agent, merged)
	}

	return merged
}

// FileTemplate renders a store artifact as a Go text/template with the
// agent's variables (facts, agent_id/name, and value). missingkey=error fails
// closed on any unknown key, so a typo never writes a file with a blank where a
// real value belongs, matching the ${...} interpolation rule for inline content.
func FileTemplate(content []byte, vars map[string]any) (string, error) {
	tmpl, err := template.New("file").Option("missingkey=error").Parse(string(content))
	if err != nil {
		return "", err
	}
	var out strings.Builder
	if err := tmpl.Execute(&out, vars); err != nil {
		return "", err
	}
	return out.String(), nil
}

// reveal opens a value's secret markers, when a resolver is configured. A
// Renderer built without one (a plan) leaves them as markers, which is the
// behaviour a plan depends on.
func (r *Renderer) reveal(ctx context.Context, agent *types.Agent, merged map[string]string) {
	if r.secrets == nil {
		return
	}
	r.secrets.Reveal(ctx, agent, merged)
}
