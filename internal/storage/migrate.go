package storage

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"log/slog"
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
// migrationLockId identifies the advisory lock the migration run holds. Any
// fixed value works; it must simply be the same in every controlplane.
const migrationLockId = 8253001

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

	// One migration run at a time across the whole deployment. Migrate runs on
	// every startup, so a rolling restart (or a second controlplane, which is the
	// point of the lock) can otherwise race two processes into applying the same
	// version, where one dies on the primary key and takes the boot with it.
	//
	// A session-level advisory lock, held for the run and released explicitly: the
	// loser waits rather than failing, and finds the work already applied. The
	// number is arbitrary but fixed; it identifies this lock, not a row.
	//
	// Everything below runs on this one connection rather than on the pool. A
	// session-level lock belongs to the session that took it, so releasing it
	// means executing on the same connection - and reading or migrating through
	// the pool while this one is checked out needs a *second* connection, which a
	// pool capped at one (the upgrade test pins it so SET search_path holds) can
	// never hand out: the run then waits on itself forever.
	connection, err := db.Conn(context.Background())
	if err != nil {
		return fmt.Errorf("taking a connection for the migration lock: %w", err)
	}
	defer connection.Close()

	if _, err := connection.ExecContext(context.Background(), `SELECT pg_advisory_lock($1);`, migrationLockId); err != nil {
		// A database without advisory locks (the memory-mode tests do not reach
		// here) should not stop a single controlplane from migrating.
		slog.Warn("advisory lock unavailable, migrating without it", slog.Any("error", err))
	} else {
		defer func() {
			if _, err := connection.ExecContext(context.Background(), `SELECT pg_advisory_unlock($1);`, migrationLockId); err != nil {
				slog.Error("releasing the migration lock failed", slog.Any("error", err))
			}
		}()
	}

	applied := map[string]bool{}
	rows, err := connection.QueryContext(context.Background(), `SELECT version FROM schema_migrations;`)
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

		transaction, err := connection.BeginTx(context.Background(), nil)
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
