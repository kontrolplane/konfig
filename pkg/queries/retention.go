package queries

import (
	"database/sql"
	"fmt"
	"time"
)

// PruneOldRecords deletes task, job, and orchestration-run rows created before
// the cutoff, returning how many were removed. Desired state, profiles, and the
// like are never pruned: only this append-only history grows unbounded. It runs
// against the database, so it operates on the
// authDB directly rather than through the Storage interface.
//
// audit_log is append-only and grows with every fleet action, so it prunes
// with the rest. An operator who needs a longer horizon than RETENTION_DAYS
// should ship the entries off the box (a JetStream consumer on events.>)
// rather than keeping them here forever.
func PruneOldRecords(db *sql.DB, cutoff time.Time) (int64, error) {

	var total int64
	for _, table := range []string{"tasks", "jobs", "orchestration_runs", "audit_log"} {
		result, err := db.Exec(`DELETE FROM `+table+` WHERE created_at < $1;`, cutoff)
		if err != nil {
			return total, fmt.Errorf("pruning %s: %w", table, err)
		}
		if affected, err := result.RowsAffected(); err == nil {
			total += affected
		}
	}

	// The converge states the pruned tasks were the last to reference.
	//
	// task_states is keyed by content, not by time, so it cannot be pruned by a
	// cutoff: one row can be the state of a converge from an hour ago and of
	// three thousand from last year. What makes a row garbage is that nothing
	// points at it any more, which only becomes true as tasks are deleted above -
	// so this runs after them, in the same sweep, rather than on a rule of its
	// own. Without it the deduplication would simply move the unbounded growth
	// from tasks into the table meant to bound it.
	result, err := db.Exec(`
		DELETE FROM task_states
		WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE tasks.state_hash = task_states.hash);`)
	if err != nil {
		return total, fmt.Errorf("pruning task_states: %w", err)
	}
	if affected, err := result.RowsAffected(); err == nil {
		total += affected
	}

	return total, nil
}
