package storage

import (
	"database/sql"
	"os"
	"sort"
	"strings"
	"testing"
)

// TestMigrationsEmbedded guards the embedded migration set: every file is
// present, non-empty, and lexically ordered (the order Migrate applies them),
// so a mis-numbered or empty migration fails the build's tests rather than a
// production startup.
func TestMigrationsEmbedded(t *testing.T) {

	entries, err := migrationsFS.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) < 2 {
		t.Fatalf("expected at least the init and ssh_hosts migrations, got %d", len(entries))
	}

	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		content, err := migrationsFS.ReadFile("migrations/" + entry.Name())
		if err != nil {
			t.Fatal(err)
		}
		if len(content) == 0 {
			t.Errorf("migration %s is empty", entry.Name())
		}
		names = append(names, entry.Name())
	}

	if !sort.StringsAreSorted(names) {
		t.Errorf("ReadDir should return migrations already sorted, got %v", names)
	}
	if names[0] != "0001_init.sql" {
		t.Errorf("first migration should be 0001_init.sql, got %q", names[0])
	}
}

// The migration's cleared timeouts do not follow its connection back into the
// pool.
//
// migrate() runs on a connection of its own and clears statement_timeout,
// lock_timeout and idle_in_transaction_session_timeout on it, because a
// migration is the one thing here allowed to take as long as it takes. Those are
// session-level settings, and sql.Conn.Close returns the connection to the pool
// rather than closing it - pgx's ResetSession checks liveness and transaction
// status without issuing a DISCARD or a RESET. So without restoring them, the
// connection goes back unbounded, and because Migrate runs at boot it is the
// hottest connection in the deployment: the runaway-query protection the pool
// exists to provide would be off for ordinary traffic until ConnMaxLifetime
// recycled it half an hour later.
//
// Asserted through NewPostgres rather than migrate() directly, because the leak
// is a property of the pool after a real boot.
func TestTheMigrationDoesNotLeakItsClearedTimeouts(t *testing.T) {

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the database-backed tests")
	}

	// Its own schema, so migrating here cannot disturb another test's tables.
	schema := "konfig_timeout_leak_test"
	setup, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := setup.Exec(`CREATE SCHEMA IF NOT EXISTS ` + schema); err != nil {
		t.Fatal(err)
	}
	setup.Close()

	separator := "?"
	if strings.Contains(url, "?") {
		separator = "&"
	}
	store, err := NewPostgres(url + separator + "search_path=" + schema)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	// Several connections, because the leaked one is whichever the migration
	// happened to take and a single read might not be handed it.
	for i := 0; i < 5; i++ {
		var statement, lock string
		if err := store.DB().QueryRow(`SHOW statement_timeout`).Scan(&statement); err != nil {
			t.Fatal(err)
		}
		if err := store.DB().QueryRow(`SHOW lock_timeout`).Scan(&lock); err != nil {
			t.Fatal(err)
		}
		if statement == "0" || lock == "0" {
			t.Fatalf("a pooled connection has statement_timeout=%q lock_timeout=%q: the migration session was handed back unbounded", statement, lock)
		}
	}
}
