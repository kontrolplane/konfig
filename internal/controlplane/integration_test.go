package controlplane

import (
	"database/sql"
	"os"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/secrets"
	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"
)

// openTestDB opens the throwaway database named by KONFIG_TEST_DATABASE_URL,
// applies migrations, and skips the test when it is not set.
func openTestDB(t *testing.T) *sql.DB {
	t.Helper()
	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the integration test")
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

// TestReconcileFullManifest reconciles every git-managed object type (reactors,
// orchestrations, schedules that reference an orchestration by name, and ssh
// hosts) against a real database, then wipes them.
func TestReconcileFullManifest(t *testing.T) {

	db := openTestDB(t)

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('full-reconcile') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"reactors", "orchestrations", "schedules", "ssh_hosts"} {
			db.Exec(`DELETE FROM `+table+` WHERE organisation_id = $1`, org)
		}
		db.Exec(`DELETE FROM organisations WHERE id = $1`, org)
	})

	cp := &Controlplane{authDB: db}

	manifest := config.Manifest{
		Reactors: []types.Reactor{{Name: "self-heal", Category: "beacon", Event: "service_down", Action: "converge", Args: map[string]interface{}{}}},
		Orchestrations: []types.Orchestration{{Name: "rollout", Steps: []types.Step{
			{Name: "converge-all", Function: "converge", Selector: types.Selector{Requirements: []types.Requirement{}}},
		}}},
		Schedules: []config.ManifestSchedule{
			{Schedule: types.Schedule{Name: "nightly", Cron: "0 3 * * *", Kind: "run", Target: types.ScheduleTarget{Function: "converge", Selector: types.Selector{Requirements: []types.Requirement{}}}}},
			{Schedule: types.Schedule{Name: "weekly", Cron: "0 4 * * 0", Kind: "orchestration"}, Orchestration: "rollout"},
		},
		SSHHosts: []types.SSHHost{{Name: "legacy", Address: "10.0.0.9", User: "root", Port: 22, Facts: map[string]string{"role": "database"}}},
	}

	changed, err := cp.reconcileManifest(org, manifest)
	if err != nil || !changed {
		t.Fatalf("reconcile create: changed=%v err=%v", changed, err)
	}

	reactors, _ := queries.ListReactors(db, org)
	orchestrations, _ := queries.ListOrchestrations(db, org)
	schedules, _ := queries.ListSchedules(db, org)
	sshHosts, _ := queries.ListSSHHosts(db, org)
	if len(reactors) != 1 || len(orchestrations) != 1 || len(schedules) != 2 || len(sshHosts) != 1 {
		t.Fatalf("counts: %d reactors, %d orchestrations, %d schedules, %d ssh hosts", len(reactors), len(orchestrations), len(schedules), len(sshHosts))
	}

	// The weekly schedule's orchestration name resolved to the live id.
	var orchestrationSchedule types.Schedule
	for _, schedule := range schedules {
		if schedule.Name == "weekly" {
			orchestrationSchedule = schedule
		}
	}
	if orchestrationSchedule.Target.OrchestrationId != orchestrations[0].Id.String() {
		t.Errorf("weekly schedule did not resolve the orchestration id: %q vs %q", orchestrationSchedule.Target.OrchestrationId, orchestrations[0].Id)
	}

	// Reconciling the identical manifest changes nothing.
	if changed, err := cp.reconcileManifest(org, manifest); err != nil || changed {
		t.Fatalf("identical reconcile: changed=%v err=%v", changed, err)
	}

	// Empty manifest wipes them all.
	if changed, err := cp.reconcileManifest(org, config.Manifest{}); err != nil || !changed {
		t.Fatalf("wipe reconcile: changed=%v err=%v", changed, err)
	}
	reactors, _ = queries.ListReactors(db, org)
	sshHosts, _ = queries.ListSSHHosts(db, org)
	if len(reactors) != 0 || len(sshHosts) != 0 {
		t.Fatalf("wipe left %d reactors, %d ssh hosts", len(reactors), len(sshHosts))
	}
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

	public, err := queries.EnsureOrgKeypair(db, org, master)
	if err != nil {
		t.Fatal(err)
	}
	again, err := queries.EnsureOrgKeypair(db, org, master)
	if err != nil || string(again) != string(public) {
		t.Fatalf("EnsureOrgKeypair not idempotent: err=%v equal=%v", err, string(again) == string(public))
	}

	sealed, err := secrets.Seal(public, "s3cret")
	if err != nil {
		t.Fatal(err)
	}
	gotPublic, private, err := queries.OrgPrivateKey(db, org, master)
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

	agentId := "dispatch-persist"
	t.Cleanup(func() { db.Exec(`DELETE FROM dispatched_state WHERE agent_id = $1`, agentId) })

	state := types.DesiredState{Files: []types.File{{Path: "/tmp/x", Content: "y"}}}
	if err := queries.SaveDispatchedState(db, agentId, state); err != nil {
		t.Fatal(err)
	}

	loaded, err := queries.LoadDispatchedStates(db)
	if err != nil {
		t.Fatal(err)
	}
	if got := loaded[agentId]; len(got.Files) != 1 || got.Files[0].Path != "/tmp/x" {
		t.Fatalf("reloaded baseline lost the state: %+v", got)
	}

	if err := queries.DeleteDispatchedState(db, agentId); err != nil {
		t.Fatal(err)
	}
	loaded, _ = queries.LoadDispatchedStates(db)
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
	t.Cleanup(func() { db.Exec(`DELETE FROM tasks WHERE id IN ($1, $2)`, old, recent) })

	db.Exec(`INSERT INTO tasks (id, agent_id, task_type, status, created_at) VALUES ($1, 'a', 'ping', 'completed', now() - interval '40 days')`, old)
	db.Exec(`INSERT INTO tasks (id, agent_id, task_type, status, created_at) VALUES ($1, 'a', 'ping', 'completed', now())`, recent)

	pruned, err := queries.PruneOldRecords(db, time.Now().AddDate(0, 0, -30))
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
