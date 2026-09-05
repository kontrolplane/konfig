package queries

import (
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
func RecordOrphans(db *sql.DB, agentId string, orphans []types.OrphanedResource) error {

	for _, orphan := range orphans {
		if _, err := db.Exec(
			`INSERT INTO orphaned_state (agent_id, resource_id, kind) VALUES ($1, $2, $3)
			 ON CONFLICT (agent_id, resource_id) DO NOTHING`,
			agentId, orphan.Id, orphan.Kind,
		); err != nil {
			return err
		}
	}
	return nil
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
func ClearOrphans(db *sql.DB, agentId string, ids []string) error {

	for _, id := range ids {
		if _, err := db.Exec(`DELETE FROM orphaned_state WHERE agent_id = $1 AND resource_id = $2`, agentId, id); err != nil {
			return err
		}
	}
	return nil
}

// ListOrphans returns an agent's ledger, oldest first: the entry that has been
// undeclared longest is the one most likely to be genuine rather than a config
// change still in flight.
func ListOrphans(db *sql.DB, agentId string) ([]types.OrphanedResource, error) {

	rows, err := db.Query(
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
func DeleteOrphans(db *sql.DB, agentId string) error {
	_, err := db.Exec(`DELETE FROM orphaned_state WHERE agent_id = $1`, agentId)
	return err
}
