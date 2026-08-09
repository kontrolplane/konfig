package storage

import (
	"database/sql"
	"embed"
	"fmt"
	"sort"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// Migrate applies every unapplied migration under migrations/, in filename
// order, each in its own transaction, recording the applied version in
// schema_migrations. Migrations are written idempotently (CREATE/ALTER ... IF
// [NOT] EXISTS), so an existing database created before this runner is
// baselined cleanly: 0001 is a no-op that records the version, and later
// migrations apply the real deltas. It is safe to run on every startup.
func Migrate(db *sql.DB) error {
	return migrate(db, "")
}

// migrate applies unapplied migrations in order. When upTo is non-empty it stops
// after applying that version, so the upgrade test can bring a database to n-1
// before applying n on top of it.
func migrate(db *sql.DB, upTo string) error {

	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version    TEXT PRIMARY KEY,
		applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
	);`)
	if err != nil {
		return fmt.Errorf("creating schema_migrations: %w", err)
	}

	applied := map[string]bool{}
	rows, err := db.Query(`SELECT version FROM schema_migrations;`)
	if err != nil {
		return fmt.Errorf("reading applied migrations: %w", err)
	}
	for rows.Next() {
		var version string
		if err := rows.Scan(&version); err != nil {
			rows.Close()
			return err
		}
		applied[version] = true
	}
	rows.Close()

	entries, err := migrationsFS.ReadDir("migrations")
	if err != nil {
		return err
	}
	versions := make([]string, 0, len(entries))
	for _, entry := range entries {
		versions = append(versions, entry.Name())
	}
	sort.Strings(versions)

	for _, version := range versions {
		if applied[version] {
			continue
		}

		statements, err := migrationsFS.ReadFile("migrations/" + version)
		if err != nil {
			return err
		}

		transaction, err := db.Begin()
		if err != nil {
			return err
		}
		if _, err := transaction.Exec(string(statements)); err != nil {
			transaction.Rollback()
			return fmt.Errorf("applying migration %s: %w", version, err)
		}
		if _, err := transaction.Exec(`INSERT INTO schema_migrations (version) VALUES ($1);`, version); err != nil {
			transaction.Rollback()
			return fmt.Errorf("recording migration %s: %w", version, err)
		}
		if err := transaction.Commit(); err != nil {
			return fmt.Errorf("committing migration %s: %w", version, err)
		}

		if upTo != "" && version == upTo {
			break
		}
	}

	return nil
}

// migrationVersions returns the migration filenames in apply order, for the
// upgrade test to find n-1 and n.
func migrationVersions() ([]string, error) {
	entries, err := migrationsFS.ReadDir("migrations")
	if err != nil {
		return nil, err
	}
	versions := make([]string, 0, len(entries))
	for _, entry := range entries {
		versions = append(versions, entry.Name())
	}
	sort.Strings(versions)
	return versions, nil
}
