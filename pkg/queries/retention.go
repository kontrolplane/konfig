package queries

import (
	"database/sql"
	"fmt"
	"time"
)

// PruneOldRecords deletes task, job, and orchestration-run rows created before
// the cutoff, returning how many were removed. Desired state, profiles, and the
// like are never pruned: only this append-only history grows unbounded. It runs
// only in postgres mode (memory storage is ephemeral), so it operates on the
// authDB directly rather than through the Storage interface.
func PruneOldRecords(db *sql.DB, cutoff time.Time) (int64, error) {

	var total int64
	// audit_log is append-only and grows with every fleet action, so it prunes with
	// the rest. An operator who needs a longer horizon than RETENTION_DAYS should
	// ship the entries off the box (a JetStream consumer on events.>) rather than
	// keeping them here forever.
	for _, table := range []string{"tasks", "jobs", "orchestration_runs", "audit_log"} {
		result, err := db.Exec(`DELETE FROM `+table+` WHERE created_at < $1;`, cutoff)
		if err != nil {
			return total, fmt.Errorf("pruning %s: %w", table, err)
		}
		if affected, err := result.RowsAffected(); err == nil {
			total += affected
		}
	}
	return total, nil
}
