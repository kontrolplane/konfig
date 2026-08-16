package controlplane

import (
	"database/sql"
	"os"
	"testing"

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
)

// TestReconcileManifestRoundTrip drives the git-authoritative reconcile through
// a real postgres: create, then delete-on-removal, then wipe. It is skipped
// unless KONFIG_TEST_DATABASE_URL points at a throwaway database, so the normal
// `go test ./...` stays DB-free.
func TestReconcileManifestRoundTrip(t *testing.T) {

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the reconcile integration test")
	}

	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	if err := storage.Migrate(db); err != nil {
		t.Fatalf("applying migrations: %v", err)
	}

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('reconcile-test') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM profiles WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM values WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM modules WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	cp := &Controlplane{authDB: db}

	full := config.Manifest{
		Profiles: []types.Profile{{Name: "web", Document: `file "m" { path = "/m" content = "x" }`, Selector: types.Selector{Requirements: []types.Requirement{}}, Includes: []types.Include{}}},
		Values:   []types.Value{{Name: "common", Data: map[string]string{"env": "demo"}, Selector: types.Selector{Requirements: []types.Requirement{}}}},
		Modules:  []types.Module{{Name: "motd", Document: `file "d" { path = "/d" content = "y" }`, Parameters: []types.ModuleParameter{}}},
	}

	// 1. Create everything.
	changed, err := cp.reconcileManifest(org, full)
	if err != nil {
		t.Fatalf("reconcile (create): %v", err)
	}
	if !changed {
		t.Fatal("creating reconcile should report changed")
	}
	assertCounts(t, db, org, 1, 1, 1)

	// 2. Reconciling the identical manifest is a no-op and reports unchanged.
	changed, err = cp.reconcileManifest(org, full)
	if err != nil {
		t.Fatalf("reconcile (no-op): %v", err)
	}
	if changed {
		t.Fatal("identical reconcile should report unchanged")
	}

	// 3. Re-declare only the profile: the value and module are deleted.
	changed, err = cp.reconcileManifest(org, config.Manifest{Profiles: full.Profiles})
	if err != nil {
		t.Fatalf("reconcile (partial): %v", err)
	}
	if !changed {
		t.Fatal("deleting reconcile should report changed")
	}
	assertCounts(t, db, org, 1, 0, 0)

	// The surviving profile is the same one, updated in place (not duplicated).
	profiles, _ := queries.ListProfiles(db, org)
	if len(profiles) != 1 || profiles[0].Name != "web" {
		t.Fatalf("expected the web profile to survive, got %+v", profiles)
	}

	// 4. Empty manifest: everything is wiped.
	changed, err = cp.reconcileManifest(org, config.Manifest{})
	if err != nil {
		t.Fatalf("reconcile (wipe): %v", err)
	}
	if !changed {
		t.Fatal("wiping reconcile should report changed")
	}
	assertCounts(t, db, org, 0, 0, 0)
}

func assertCounts(t *testing.T, db *sql.DB, org uuid.UUID, profiles, values, modules int) {
	t.Helper()
	p, _ := queries.ListProfiles(db, org)
	v, _ := queries.ListValues(db, org)
	m, _ := queries.ListModules(db, org)
	if len(p) != profiles || len(v) != values || len(m) != modules {
		t.Fatalf("counts: got profiles=%d values=%d modules=%d, want %d/%d/%d", len(p), len(v), len(m), profiles, values, modules)
	}
}
