package controlplane

import (
	"context"
	"log/slog"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/targeting"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The orphan ledger's write side.
//
// A resource removed from the configuration used to leave no trace at all: it
// stopped being dispatched, and stayed on every host that had it. The
// partial-converge baseline is the record that makes the removal knowable, and
// this is where it is read in that direction - once, at the moment it happens,
// because the same converge replaces the baseline it was derived from.
//
// Nothing here deletes anything on a host. A resource kind has no universal
// inverse (see targeting.Orphaned), so what an orphan gets is an entry an
// operator can read and act on.
// The overwhelmingly common case is a drift converge dispatching the state it
// dispatched last time: both sets are empty and the ledger costs no queries at
// all, which is what lets this sit in the dispatch path of every converge in the
// fleet. Additions are recorded before the clear, so a resource that left and
// returned inside one converge - a rename that changed nothing else - does not
// linger on the ledger until the next config change.
func (cp *Controlplane) updateOrphanLedger(ctx context.Context, agentId string, previous, state types.DesiredState) {

	if cp.authDB == nil {
		return
	}

	orphaned := targeting.Orphaned(previous, state)
	redeclared := targeting.Redeclared(previous, state)

	if len(orphaned) == 0 && len(redeclared) == 0 {
		return
	}

	if len(orphaned) > 0 {
		if err := queries.RecordOrphans(ctx, cp.authDB, agentId, orphaned); err != nil {
			slog.Error("recording orphaned resources failed",
				slog.String("agent_id", agentId), slog.Any("error", err))
		} else {
			slog.Info("resources are no longer declared",
				slog.String("agent_id", agentId), slog.Int("count", len(orphaned)))
		}
	}

	if len(redeclared) > 0 {
		if err := queries.ClearOrphans(ctx, cp.authDB, agentId, redeclared); err != nil {
			slog.Error("clearing orphaned resources failed",
				slog.String("agent_id", agentId), slog.Any("error", err))
		}
	}
}
