package controlplane

import (
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Organisation scoping for the agent, task, and job routes.
//
// The handlers in pkg/handlers were written org-scoped from the start, reading
// the organisation off the request and filtering in SQL. The routes in this
// command were not: they predate organisations and address agents by an id that
// is the hostname, so `GET /agents/{id}/state` returned any tenant's merged
// desired state (files, commands, users, opened secret values) to anyone who
// could guess a hostname, and `GET /agents` returned the whole deployment.
//
// The rule these helpers apply: a request sees an agent only when the agent
// belongs to the caller's organisation. A mismatch reports 404 rather than 403,
// because 403 confirms that an id exists in some other tenant, and the existence
// of a hostname is itself worth nothing to leak.
//
// With authentication off there is no user and no organisation, and
// every route is open by design (see checkAuthConfig), so scoping is skipped
// there rather than made to fail closed against a nil organisation.

// scoped reports whether organisation scoping applies to this deployment, with
// the caller's organisation when it does.
func (cp *Controlplane) scoped(r *http.Request) (uuid.UUID, bool) {
	if cp.authDB == nil {
		return uuid.Nil, false
	}
	return middlewares.GetOrganisationIdentifier(r.Context()), true
}

// agentInCallerOrg loads an agent and confirms the caller may see it, writing
// the response and returning false when it may not. Every by-id agent route
// goes through this, so adding a route means adding one call rather than
// remembering a filter.
// An agent that enrolled with the global token carries no organisation and is
// visible to nobody once scoping is on: it belongs to no tenant, so there is no
// tenant it can be shown to without picking one arbitrarily.
func (cp *Controlplane) agentInCallerOrg(w http.ResponseWriter, r *http.Request, agentId string) (*types.Agent, bool) {

	agent, err := cp.storage.GetAgent(r.Context(), agentId)
	if err != nil {
		http.Error(w, "agent not found", http.StatusNotFound)
		return nil, false
	}

	organisationId, enforce := cp.scoped(r)
	if !enforce {
		return agent, true
	}

	if organisationId == uuid.Nil || agent.OrganisationId != organisationId {
		http.Error(w, "agent not found", http.StatusNotFound)
		return nil, false
	}

	return agent, true
}

// visibleAgents lists the agents the caller may see: their organisation's, or
// the whole fleet when authentication is off.
func (cp *Controlplane) visibleAgents(r *http.Request) ([]*types.Agent, error) {

	organisationId, enforce := cp.scoped(r)

	// Unscoped: authentication is off, so the caller sees the whole fleet.
	if !enforce {
		return cp.storage.ListAgents(r.Context())
	}

	// A caller with no organisation sees nothing, which is the same answer the
	// filter used to give: there is no tenant to show them without picking one.
	// Said here rather than left to a query on the zero uuid, because "no
	// organisation means no agents" is a rule and not a coincidence of how
	// postgres compares a nil uuid.
	if organisationId == uuid.Nil {
		return []*types.Agent{}, nil
	}

	// Scoped in the query rather than after it. This read the whole deployment's
	// agent table - every tenant's hosts, each with its facts blob - and dropped
	// the ones that did not match, on the endpoint an open console polls.
	return cp.storage.ListAgentsByOrganisation(r.Context(), organisationId)
}

// visibleAgentIds is visibleAgents as a set, for filtering rows that carry an
// agent id (tasks, converge summaries) without a second lookup each.
func (cp *Controlplane) visibleAgentIds(r *http.Request) (map[string]bool, bool, error) {

	if _, enforce := cp.scoped(r); !enforce {
		return nil, false, nil
	}

	agents, err := cp.visibleAgents(r)
	if err != nil {
		return nil, true, err
	}

	ids := make(map[string]bool, len(agents))
	for _, agent := range agents {
		ids[agent.Id] = true
	}
	return ids, true, nil
}

// sshTaskPrefix is how an agentless host's tasks are keyed: an ssh_host has no
// agent row, so its results ride under a synthetic id.
const sshTaskPrefix = "ssh:"

// taskInCallerOrg reports whether the caller may see a task. A task's tenant is
// its target's: an agent's organisation, or, for the agentless half of a
// fan-out, the organisation that declares the ssh_host it names.
func (cp *Controlplane) taskInCallerOrg(w http.ResponseWriter, r *http.Request, task *types.Task) bool {

	if !strings.HasPrefix(task.AgentId, sshTaskPrefix) {
		_, ok := cp.agentInCallerOrg(w, r, task.AgentId)
		return ok
	}

	organisationId, enforce := cp.scoped(r)
	if !enforce {
		return true
	}

	name := strings.TrimPrefix(task.AgentId, sshTaskPrefix)
	hosts, err := queries.ListSSHHosts(r.Context(), cp.authDB, organisationId)
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return false
	}
	for _, host := range hosts {
		if host.Name == name {
			return true
		}
	}

	http.Error(w, "task not found", http.StatusNotFound)
	return false
}

// jobInCallerOrg reports whether the caller may see a job. Jobs carry the
// organisation they were dispatched for; one recorded before that column
// existed carries none and is visible only with authentication off, which is the same
// fail-closed choice as an unassigned agent.
func (cp *Controlplane) jobInCallerOrg(r *http.Request, job *types.Job) bool {

	organisationId, enforce := cp.scoped(r)
	if !enforce {
		return true
	}
	return organisationId != uuid.Nil && job.OrganisationId == organisationId
}
