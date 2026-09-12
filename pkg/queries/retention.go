package queries

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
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
// pruneBatch is how many rows one delete statement removes.
//
// The sweep used to issue one unbounded DELETE per table, which is fine on a
// database that has always had a retention horizon and catastrophic on the one
// that just got its first: an operator setting RETENTION_DAYS on a fleet that
// has been recording since install deletes everything past the horizon in a
// single statement. At the growth rate 0008 works through in its header - a
// couple of hundred agents crossing a million task rows in three weeks - that is
// tens of millions of rows in one transaction, holding row locks on tasks for
// the duration, blocking the converge writes trying to insert into it, and
// writing one enormous WAL burst.
//
// Batching keeps each transaction short, so locks are released between batches
// and live writes interleave with the sweep instead of queueing behind it. The
// number is a balance: large enough that the per-statement overhead disappears,
// small enough that no single batch holds locks long enough to notice.
const pruneBatch = 5000

func PruneOldRecords(ctx context.Context, db *sql.DB, cutoff time.Time) (int64, error) {

	var total int64
	for _, table := range []string{"tasks", "jobs", "orchestration_runs", "audit_log"} {
		// ctid rather than id: it is the physical row address, so the subquery
		// hands the delete exactly the rows it found without a second lookup,
		// and it works identically on the three tables whose primary keys differ.
		statement := `DELETE FROM ` + table + ` WHERE ctid IN (
			SELECT ctid FROM ` + table + ` WHERE created_at < $1 LIMIT ` + strconv.Itoa(pruneBatch) + `);`

		for {
			result, err := db.ExecContext(ctx, statement, cutoff)
			if err != nil {
				return total, fmt.Errorf("pruning %s: %w", table, err)
			}
			affected, err := result.RowsAffected()
			if err != nil {
				break
			}
			total += affected
			if affected < pruneBatch {
				break
			}
		}
	}

	// This runs whether or not the loop above removed anything, and it has to.
	// Deleting old tasks is not the only thing that unreferences a state: tasks
	// cascade from agents, so deregistering a host drops its whole task history
	// without this sweep being involved at all. Skipping the anti-join on a
	// pruned-nothing run would leave those states until some later sweep happened
	// to delete a row for an unrelated reason. task_states holds one row per
	// distinct state rather than per task - that is what it is for - so the scan
	// is over a table kept small by design.

	// The converge states the pruned tasks were the last to reference.
	//
	// task_states is keyed by content, not by time, so it cannot be pruned by a
	// cutoff: one row can be the state of a converge from an hour ago and of
	// three thousand from last year. What makes a row garbage is that nothing
	// points at it any more, which only becomes true as tasks are deleted above -
	// so this runs after them, in the same sweep, rather than on a rule of its
	// own. Without it the deduplication would simply move the unbounded growth
	// from tasks into the table meant to bound it.
	for {
		result, err := db.ExecContext(ctx, `
			DELETE FROM task_states WHERE ctid IN (
				SELECT ctid FROM task_states
				WHERE NOT EXISTS (SELECT 1 FROM tasks WHERE tasks.state_hash = task_states.hash)
				LIMIT `+strconv.Itoa(pruneBatch)+`);`)
		if err != nil {
			return total, fmt.Errorf("pruning task_states: %w", err)
		}
		affected, err := result.RowsAffected()
		if err != nil {
			break
		}
		total += affected
		if affected < pruneBatch {
			break
		}
	}

	return total, nil
}
