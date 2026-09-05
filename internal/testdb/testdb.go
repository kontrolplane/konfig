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
