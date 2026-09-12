package queries

import (
	"context"
	"database/sql"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The orphan ledger: resources an agent was dispatched that the configuration
// no longer declares.
//
// A ledger rather than a derived view, and the reason is in the mechanism.
// Orphans are computed from the transition out of the partial-converge baseline
// (dispatched_state), and the same converge that computes them overwrites that
// baseline - so a resource's disappearance is observable exactly once. Recorded
// when it happens or lost.

// RecordOrphans adds newly-undeclared resources to an agent's ledger.
//
// DO NOTHING on conflict rather than an upsert: orphaned_at is a first sighting.
// Refreshing it on every converge would make a resource that has been
// undeclared for a month read as noticed on this sweep, and the age is the whole
// reason an operator would act on one entry before another.
// One statement, and here that is about atomicity rather than speed.
//
// A resource's disappearance is observable exactly once - the converge that
// computes it overwrites the baseline it was computed from - so a write that
// fails halfway does not leave a partial ledger to be completed on the next
// sweep. It permanently loses the orphans it had not reached yet, because
// nothing will ever compute them again. A statement per orphan meant a
// connection reset in the middle was exactly that.
//
// unnest makes the whole batch one statement, which postgres applies or rejects
// as a unit, so the ledger either records this converge's orphans or records
// none of them and returns an error saying so.
func RecordOrphans(ctx context.Context, db *sql.DB, agentId string, orphans []types.OrphanedResource) error {

	if len(orphans) == 0 {
		return nil
	}

	ids := make([]string, 0, len(orphans))
	kinds := make([]string, 0, len(orphans))
	for _, orphan := range orphans {
		ids = append(ids, orphan.Id)
		kinds = append(kinds, orphan.Kind)
	}

	_, err := db.ExecContext(ctx,
		`INSERT INTO orphaned_state (agent_id, resource_id, kind)
		 SELECT $1, entry.resource_id, entry.kind
		 FROM unnest($2::text[], $3::text[]) AS entry(resource_id, kind)
		 ON CONFLICT (agent_id, resource_id) DO NOTHING`,
		agentId, ids, kinds,
	)
	return err
}

// ClearOrphans removes ids from an agent's ledger, for resources the
// configuration declares again. Re-declaring is the operator saying they want it
// after all, and the entry has to go or the list becomes one people learn to
// ignore.
//
// A statement per id rather than one against an array: the caller passes only
// the ids this converge *added*, which is a handful on a config change and empty
// on every drift converge, and deleting a row that was never there is the
// cheapest possible no-op. Building it as an array parameter would buy nothing
// and add a driver-specific encoding to the one path that must not break.
func ClearOrphans(ctx context.Context, db *sql.DB, agentId string, ids []string) error {

	for _, id := range ids {
		if _, err := db.ExecContext(ctx, `DELETE FROM orphaned_state WHERE agent_id = $1 AND resource_id = $2`, agentId, id); err != nil {
			return err
		}
	}
	return nil
}

// ListOrphans returns an agent's ledger, oldest first: the entry that has been
// undeclared longest is the one most likely to be genuine rather than a config
// change still in flight.
func ListOrphans(ctx context.Context, db *sql.DB, agentId string) ([]types.OrphanedResource, error) {

	rows, err := db.QueryContext(ctx,
		`SELECT resource_id, kind, orphaned_at FROM orphaned_state WHERE agent_id = $1 ORDER BY orphaned_at, resource_id`,
		agentId,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	orphans := []types.OrphanedResource{}
	for rows.Next() {
		var orphan types.OrphanedResource
		if err := rows.Scan(&orphan.Id, &orphan.Kind, &orphan.OrphanedAt); err != nil {
			return nil, err
		}
		orphans = append(orphans, orphan)
	}
	return orphans, rows.Err()
}

// DeleteOrphans forgets an agent's whole ledger (on deregister), beside the
// dispatched state it was derived from.
func DeleteOrphans(ctx context.Context, db *sql.DB, agentId string) error {
	_, err := db.ExecContext(ctx, `DELETE FROM orphaned_state WHERE agent_id = $1`, agentId)
	return err
}
