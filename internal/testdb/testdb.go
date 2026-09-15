// Package testdb opens a migrated postgres database for tests.
//
// The controlplane's subsystems each need one, and each had been growing its own
// copy of the same fifteen lines. The skip is the important part: a checkout with
// no KONFIG_TEST_DATABASE_URL set runs the rest of the suite rather than failing,
// so `go test ./...` is useful without a database while the database-backed tests
// stay real when one is configured.
package testdb

import (
	"database/sql"
	"os"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/kontrolplane/konfig/internal/storage"
)

// Open returns a migrated database, or skips the test when none is configured.
// The connection is closed when the test ends.
func Open(t *testing.T) *sql.DB {
	t.Helper()

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the database-backed tests")
	}

	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	if err := storage.Migrate(db); err != nil {
		t.Fatalf("applying migrations: %v", err)
	}

	return db
}

// Agents inserts the agent rows a test's fixtures reference, and removes them
// when it ends.
//
// Every table that records something about a host - dispatched_state,
// orphaned_state, agent_inventory, desired_state, tasks - carries a foreign key
// to agents(id), added in migration 0019. The integration tests predate those
// keys and wrote rows for agent ids that were never inserted, so each one either
// failed with a constraint violation or, where the insert's error was discarded,
// silently wrote nothing and left the test asserting against an empty table. The
// fixture was the thing that was wrong, not the schema: a host that does not
// exist has no dispatched state, and the constraint is right to say so.
//
// The delete cascades, so it also clears whatever the test wrote about the agent
// and the next run starts clean. A background context rather than the test's,
// because cleanup runs after the test's context is cancelled.
func Agents(t *testing.T, db *sql.DB, ids ...string) {
	t.Helper()

	for _, id := range ids {
		if _, err := db.Exec(
			`INSERT INTO agents (id, name, status, last_seen) VALUES ($1, $1, 'online', now())
			 ON CONFLICT (id) DO NOTHING`, id); err != nil {
			t.Fatalf("seeding agent %s: %v", id, err)
		}
	}

	t.Cleanup(func() {
		for _, id := range ids {
			if _, err := db.Exec(`DELETE FROM agents WHERE id = $1`, id); err != nil {
				t.Errorf("removing agent %s: %v", id, err)
			}
		}
	})
}
