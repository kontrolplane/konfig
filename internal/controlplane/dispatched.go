package controlplane

import (
	"context"
	"database/sql"
	"log/slog"
	"sync"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// dispatchTracker remembers the last source-resolved desired state sent to each
// agent, which is what makes a partial converge possible: a config change diffs
// against this and dispatches only the changed resources and their requisite
// closure, rather than the whole state to the whole fleet.
//
// It is persisted as well as held. Without that, a controlplane restart makes
// every agent's baseline unknown, and the first converge after a deploy is a
// full state to every host at once - which is exactly when a fleet can least
// afford it. Reloaded on startup, so the diff survives.
//
// A type rather than three methods and a mutex on the controlplane, because the
// invariant is worth naming: the in-memory map and the table have to agree, and
// every write here does both. Not its own package, because sixty lines behind an
// import is harder to read than sixty lines with a name.
type dispatchTracker struct {
	mu     sync.Mutex
	states map[string]types.DesiredState

	// db persists the baseline. Nil in tests, where the tracker is in-memory
	// only and a restart is not a thing that happens.
	db *sql.DB
}

func newDispatchTracker() *dispatchTracker {
	return &dispatchTracker{states: map[string]types.DesiredState{}}
}

// restore seeds the baseline from what was persisted before a restart, so the
// next config-change converge sends only what changed.
func (d *dispatchTracker) restore(ctx context.Context, db *sql.DB) {

	d.db = db

	states, err := queries.LoadDispatchedStates(ctx, db)
	if err != nil {
		slog.Error("loading dispatched state baseline failed", slog.Any("error", err))
		return
	}
	if len(states) == 0 {
		return
	}

	d.mu.Lock()
	d.states = states
	d.mu.Unlock()

	slog.Info("restored partial-converge baseline", slog.Int("count", len(states)))
}

// get returns the last state dispatched to an agent, and whether there was one.
func (d *dispatchTracker) get(agentId string) (types.DesiredState, bool) {

	d.mu.Lock()
	defer d.mu.Unlock()

	state, ok := d.states[agentId]
	return state, ok
}

// set records what was just dispatched.
// It persists so the diff survives a restart, best effort: a write failure only
// costs a full converge next time, so it must never block a dispatch.
func (d *dispatchTracker) set(ctx context.Context, agentId string, state types.DesiredState) {

	d.mu.Lock()
	d.states[agentId] = state
	d.mu.Unlock()

	if d.db != nil {
		if err := queries.SaveDispatchedState(ctx, d.db, agentId, state); err != nil {
			slog.Error("persisting dispatched state for agent failed", slog.String("agent_id", agentId), slog.Any("error", err))
		}
	}
}

// forget drops an agent's baseline, so its next converge sends everything. Used
// when an agent is deregistered.
func (d *dispatchTracker) forget(ctx context.Context, agentId string) {

	d.mu.Lock()
	delete(d.states, agentId)
	d.mu.Unlock()

	if d.db != nil {
		if err := queries.DeleteDispatchedState(ctx, d.db, agentId); err != nil {
			slog.Error("forgetting dispatched state for agent failed", slog.String("agent_id", agentId), slog.Any("error", err))
		}
	}
}
