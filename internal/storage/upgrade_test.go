package storage

import (
	"database/sql"
	"os"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
)

// TestMigrateUpgradeFromPrevious is the n-1 -> n upgrade gate: it brings a fresh
// database to the previous schema version, inserts a row, then applies the
// newest migration on top, the exact path a release upgrade takes. It asserts
// the upgrade succeeds and the pre-existing data survives. Run in a throwaway
// schema so it cannot collide with tests sharing KONFIG_TEST_DATABASE_URL, and
// skipped when that is unset.
func TestMigrateUpgradeFromPrevious(t *testing.T) {

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the migration upgrade test")
	}

	versions, err := migrationVersions()
	if err != nil {
		t.Fatal(err)
	}
	if len(versions) < 2 {
		t.Skip("need at least two migrations to test an n-1 -> n upgrade")
	}
	previous := versions[len(versions)-2]
	latest := versions[len(versions)-1]

	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	// Pin to one connection so SET search_path holds for every later query, and
	// the whole test stays inside its own schema.
	db.SetMaxOpenConns(1)

	if _, err := db.Exec(`DROP SCHEMA IF EXISTS konfig_upgrade_test CASCADE`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE SCHEMA konfig_upgrade_test`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(`DROP SCHEMA IF EXISTS konfig_upgrade_test CASCADE`) })
	if _, err := db.Exec(`SET search_path TO konfig_upgrade_test`); err != nil {
		t.Fatal(err)
	}

	// Bring the database to n-1.
	if err := migrate(db, previous); err != nil {
		t.Fatalf("migrating to previous version %s: %v", previous, err)
	}
	if got := countMigrations(t, db); got != len(versions)-1 {
		t.Fatalf("expected %d migrations at n-1, got %d", len(versions)-1, got)
	}

	// Data an upgrade must preserve (organisations exists from 0001).
	var org string
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('upgrade') RETURNING id`).Scan(&org); err != nil {
		t.Fatalf("seeding pre-upgrade data: %v", err)
	}

	// Apply n on top: the upgrade.
	if err := Migrate(db); err != nil {
		t.Fatalf("upgrading %s -> %s: %v", previous, latest, err)
	}
	if got := countMigrations(t, db); got != len(versions) {
		t.Fatalf("expected %d migrations after the upgrade, got %d", len(versions), got)
	}

	var survived int
	db.QueryRow(`SELECT count(*) FROM organisations WHERE id = $1`, org).Scan(&survived)
	if survived != 1 {
		t.Error("pre-upgrade data did not survive the migration")
	}
}

func countMigrations(t *testing.T, db *sql.DB) int {
	t.Helper()
	var count int
	if err := db.QueryRow(`SELECT count(*) FROM schema_migrations`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}
