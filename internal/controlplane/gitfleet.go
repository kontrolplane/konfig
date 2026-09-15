package controlplane

import (
	"context"
	"log/slog"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The controlplane's side of gitsync.Fleet: what a sync hands back once it has
// changed an organisation's configuration.
//
// These four methods are deliberately the whole surface. A sync knows how to
// clone a repository and reconcile an organisation against it; it must not also
// know how state is dispatched, how events reach the bus, or what the drift
// sweep caches. Keeping that behind an interface is what stops "reconcile the
// config" and "roll it out" from growing back into one thing.

// ConvergeOrganisation dispatches a partial converge to every online agent in
// the organisation. Partial dispatch diffs against the last dispatched state, so
// agents whose effective state did not change receive nothing.
// The agentless half runs too. An ssh_host is declared by the same profiles and
// targeted by the same selectors as an agent, so a sync that changed its
// configuration has to reach it: before this, a merged pull request converged
// the agents within seconds and left the inventory hosts on their previous state
// until somebody ran a converge by hand. It runs in the background, because an
// ssh converge dials, gathers facts and runs a remote applier, and the sync that
// triggered it should not wait on the whole inventory.
func (cp *Controlplane) ConvergeOrganisation(ctx context.Context, organisationId uuid.UUID) {

	// Under a sweep, like the drift check.
	//
	// This is the path a merged pull request takes, which makes it the most
	// fleet-wide operation the controlplane performs - and it was the one
	// rendering without a cache. Every agent in the loop below re-read the
	// organisation's profiles, values, modules and git source, and re-parsed
	// every matching profile's HCL, to produce state identical to the agent
	// before it. For a thousand agents that is thousands of queries and
	// thousands of parses, all of them on the sync goroutine, holding up every
	// other organisation's sync for the duration.
	cp.render.BeginSweep(ctx)
	defer cp.render.EndSweep()

	// Scoped in the query. This used to read every agent in the deployment - all
	// of them, with their facts - and drop the ones belonging to other tenants in
	// Go, on a path that runs whenever any organisation's configuration changes.
	agents, err := cp.storage.ListAgentsByOrganisation(ctx, organisationId)
	if err != nil {
		slog.Error("listing agents for converge on sync failed", slog.Any("error", err))
		return
	}

	// Guarded per agent, the way driftSweep guards the identical call and for
	// the reason its comment gives: "a panic on one host's converge must not
	// take the worker with it". Here the worker is worse than a worker - this
	// runs on the git sync goroutine, which serves every organisation in the
	// deployment, and Watch's only protection is a panics.Go around the whole
	// loop. So one recovered panic under one tenant's render ended git sync
	// for every tenant, permanently: the controlplane stays up, serves the
	// API and heartbeats agents, and never syncs another merged commit.
	for _, agent := range agents {
		if agent.Status != types.AgentStatusOnline {
			continue
		}
		func() {
			defer panics.Guard("converge on sync for " + agent.Id)
			cp.converge(ctx, agent.Id, dispatchPartial)
		}()
	}

	// The controlplane's context, not the sync's: a sync started by the /git-source
	// sync-now route ends with its response, and the inventory converge it kicked
	// off is the half that was always meant to outlive it.
	panics.Go("ssh converge for an organisation after sync", func() { cp.convergeOrganisationSSH(cp.ctx, organisationId) })
}

// EmitEvent publishes a fleet event. Exported for gitsync.Fleet; emitEvent is
// the same thing for callers inside this package.
func (cp *Controlplane) EmitEvent(category, name, agentId string, organisationId uuid.UUID, data map[string]interface{}) {
	cp.emitEvent(category, name, agentId, organisationId, data)
}

// InvalidateConfigCache drops the drift sweep's cached profiles and values,
// which a reconcile has just made stale.
func (cp *Controlplane) InvalidateConfigCache() {
	cp.render.Invalidate()
}

// ObserveSync records one sync's outcome for /metrics.
func (cp *Controlplane) ObserveSync(err error) {
	cp.metrics.observeGitSync(err)
}
