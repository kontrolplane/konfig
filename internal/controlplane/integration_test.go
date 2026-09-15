package controlplane

import (
	"database/sql"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/internal/testdb"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/secrets"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
)

// openTestDB opens the throwaway database named by KONFIG_TEST_DATABASE_URL,
// applies migrations, and skips the test when it is not set. The subsystem
// packages reach for internal/testdb directly; this alias keeps the many call
// sites in this package short.
func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	return testdb.Open(t)
}

// TestOrgKeypairRoundTrip generates an org keypair, seals a secret to its
// public key, and opens it with the private key the controlplane decrypts at
// render time. EnsureOrgKeypair is idempotent, so a second call returns the
// same public key.
func TestOrgKeypairRoundTrip(t *testing.T) {

	db := openTestDB(t)

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('secrets-org') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM org_keys WHERE organisation_id = $1`, org)
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	master := make([]byte, 32)
	for i := range master {
		master[i] = byte(i)
	}

	public, err := queries.EnsureOrgKeypair(t.Context(), db, org, master)
	if err != nil {
		t.Fatal(err)
	}
	again, err := queries.EnsureOrgKeypair(t.Context(), db, org, master)
	if err != nil || string(again) != string(public) {
		t.Fatalf("EnsureOrgKeypair not idempotent: err=%v equal=%v", err, string(again) == string(public))
	}

	sealed, err := secrets.Seal(public, "s3cret")
	if err != nil {
		t.Fatal(err)
	}
	gotPublic, private, err := queries.OrgPrivateKey(t.Context(), db, org, master)
	if err != nil {
		t.Fatal(err)
	}
	opened, err := secrets.Open(gotPublic, private, sealed)
	if err != nil || opened != "s3cret" {
		t.Fatalf("render-time open: got %q err=%v", opened, err)
	}
}

// TestDispatchedStatePersistence saves an agent's dispatched state, reloads it
// the way a restart would, and confirms delete removes it: the partial-converge
// baseline survives a controlplane restart.
func TestDispatchedStatePersistence(t *testing.T) {

	db := openTestDB(t)

	// dispatched_state references agents(id), so the host has to exist before
	// anything can be recorded about it. Seeding it also removes the row on the
	// way out, since the delete cascades.
	agentId := "dispatch-persist"
	testdb.Agents(t, db, agentId)

	state := types.DesiredState{Files: []types.File{{Path: "/tmp/x", Content: "y"}}}
	if err := queries.SaveDispatchedState(t.Context(), db, agentId, state); err != nil {
		t.Fatal(err)
	}

	loaded, err := queries.LoadDispatchedStates(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if got := loaded[agentId]; len(got.Files) != 1 || got.Files[0].Path != "/tmp/x" {
		t.Fatalf("reloaded baseline lost the state: %+v", got)
	}

	if err := queries.DeleteDispatchedState(t.Context(), db, agentId); err != nil {
		t.Fatal(err)
	}
	loaded, _ = queries.LoadDispatchedStates(t.Context(), db)
	if _, ok := loaded[agentId]; ok {
		t.Fatal("delete should have removed the baseline")
	}
}

// TestPruneOldRecords verifies the retention sweep removes rows past the cutoff
// and keeps newer ones.
func TestPruneOldRecords(t *testing.T) {

	db := openTestDB(t)

	old := "prune-old"
	recent := "prune-recent"

	// The agent the tasks belong to, and the errors these inserts used to throw
	// away. Discarding them is why this failed as "expected at least the old task
	// pruned, got 0" rather than saying the row was never written: tasks
	// references agents(id), so both inserts violated the constraint in silence
	// and the sweep then correctly found nothing to prune.
	const host = "prune-host"
	testdb.Agents(t, db, host)
	t.Cleanup(func() { db.Exec(`DELETE FROM tasks WHERE id IN ($1, $2)`, old, recent) })

	insertTask := func(id string, age string) {
		t.Helper()
		if _, err := db.Exec(
			`INSERT INTO tasks (id, agent_id, task_type, status, created_at)
			 VALUES ($1, $2, 'ping', 'completed', now() - $3::interval)`, id, host, age); err != nil {
			t.Fatalf("seeding task %s: %v", id, err)
		}
	}
	insertTask(old, "40 days")
	insertTask(recent, "0 days")

	pruned, err := queries.PruneOldRecords(t.Context(), db, time.Now().AddDate(0, 0, -30))
	if err != nil {
		t.Fatalf("prune: %v", err)
	}
	if pruned < 1 {
		t.Fatalf("expected at least the old task pruned, got %d", pruned)
	}

	var remaining int
	db.QueryRow(`SELECT count(*) FROM tasks WHERE id = $1`, old).Scan(&remaining)
	if remaining != 0 {
		t.Error("old task should have been pruned")
	}
	db.QueryRow(`SELECT count(*) FROM tasks WHERE id = $1`, recent).Scan(&remaining)
	if remaining != 1 {
		t.Error("recent task should have survived")
	}
}

// TestMigrateIdempotent runs the migrator twice and checks the version table.
func TestMigrateIdempotent(t *testing.T) {

	db := openTestDB(t)

	if err := storage.Migrate(db); err != nil {
		t.Fatalf("second migrate: %v", err)
	}

	var count int
	if err := db.QueryRow(`SELECT count(*) FROM schema_migrations`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count < 2 {
		t.Fatalf("expected at least 2 recorded migrations, got %d", count)
	}
}
