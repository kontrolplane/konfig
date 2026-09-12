package gitsync

import (
	"database/sql"
	"testing"

	"github.com/kontrolplane/konfig/pkg/config"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/google/uuid"
	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/kontrolplane/konfig/internal/testdb"
)

// TestReconcileManifestRoundTrip drives the git-authoritative reconcile through
// a real postgres: create, then delete-on-removal, then wipe. It is skipped
// unless KONFIG_TEST_DATABASE_URL points at a throwaway database, so the normal
// `go test ./...` stays DB-free.
//
// 2. Reconciling the identical manifest is a no-op and reports unchanged.
// 3. Re-declare only the profile: the value and module are deleted. The
// surviving profile is the same one, updated in place (not duplicated).
func TestReconcileManifestRoundTrip(t *testing.T) {

	db := testdb.Open(t)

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

	sy, _ := testSyncer(db)

	full := config.Manifest{
		Profiles: []types.Profile{{Name: "web", Document: `file "m" { path = "/m" content = "x" }`, Selector: types.Selector{Requirements: []types.Requirement{}}, Includes: []types.Include{}}},
		Values:   []types.Value{{Name: "common", Data: map[string]string{"env": "demo"}, Selector: types.Selector{Requirements: []types.Requirement{}}}},
		Modules:  []types.Module{{Name: "motd", Document: `file "d" { path = "/d" content = "y" }`, Parameters: []types.ModuleParameter{}}},
	}

	changed, err := sy.ReconcileManifest(t.Context(), org, full)
	if err != nil {
		t.Fatalf("reconcile (create): %v", err)
	}
	if !changed {
		t.Fatal("creating reconcile should report changed")
	}
	assertCounts(t, db, org, 1, 1, 1)

	changed, err = sy.ReconcileManifest(t.Context(), org, full)
	if err != nil {
		t.Fatalf("reconcile (no-op): %v", err)
	}
	if changed {
		t.Fatal("identical reconcile should report unchanged")
	}

	changed, err = sy.ReconcileManifest(t.Context(), org, config.Manifest{Profiles: full.Profiles})
	if err != nil {
		t.Fatalf("reconcile (partial): %v", err)
	}
	if !changed {
		t.Fatal("deleting reconcile should report changed")
	}
	assertCounts(t, db, org, 1, 0, 0)

	profiles, _ := queries.ListProfiles(t.Context(), db, org)
	if len(profiles) != 1 || profiles[0].Name != "web" {
		t.Fatalf("expected the web profile to survive, got %+v", profiles)
	}

	changed, err = sy.ReconcileManifest(t.Context(), org, config.Manifest{})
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
	p, _ := queries.ListProfiles(t.Context(), db, org)
	v, _ := queries.ListValues(t.Context(), db, org)
	m, _ := queries.ListModules(t.Context(), db, org)
	if len(p) != profiles || len(v) != values || len(m) != modules {
		t.Fatalf("counts: got profiles=%d values=%d modules=%d, want %d/%d/%d", len(p), len(v), len(m), profiles, values, modules)
	}
}

// TestReconcileFullManifest reconciles every git-managed object type (reactors,
// orchestrations, schedules that reference an orchestration by name, and ssh
// hosts) against a real database, then wipes them.
//
// The weekly schedule's orchestration name resolved to the live id.
// Reconciling the identical manifest changes nothing.
func TestReconcileFullManifest(t *testing.T) {

	db := testdb.Open(t)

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

	sy, _ := testSyncer(db)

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

	changed, err := sy.ReconcileManifest(t.Context(), org, manifest)
	if err != nil || !changed {
		t.Fatalf("reconcile create: changed=%v err=%v", changed, err)
	}

	reactors, _ := queries.ListReactors(t.Context(), db, org)
	orchestrations, _ := queries.ListOrchestrations(t.Context(), db, org)
	schedules, _ := queries.ListSchedules(t.Context(), db, org)
	sshHosts, _ := queries.ListSSHHosts(t.Context(), db, org)
	if len(reactors) != 1 || len(orchestrations) != 1 || len(schedules) != 2 || len(sshHosts) != 1 {
		t.Fatalf("counts: %d reactors, %d orchestrations, %d schedules, %d ssh hosts", len(reactors), len(orchestrations), len(schedules), len(sshHosts))
	}

	var orchestrationSchedule types.Schedule
	for _, schedule := range schedules {
		if schedule.Name == "weekly" {
			orchestrationSchedule = schedule
		}
	}
	if orchestrationSchedule.Target.OrchestrationId != orchestrations[0].Id.String() {
		t.Errorf("weekly schedule did not resolve the orchestration id: %q vs %q", orchestrationSchedule.Target.OrchestrationId, orchestrations[0].Id)
	}

	if changed, err := sy.ReconcileManifest(t.Context(), org, manifest); err != nil || changed {
		t.Fatalf("identical reconcile: changed=%v err=%v", changed, err)
	}

	if changed, err := sy.ReconcileManifest(t.Context(), org, config.Manifest{}); err != nil || !changed {
		t.Fatalf("wipe reconcile: changed=%v err=%v", changed, err)
	}
	reactors, _ = queries.ListReactors(t.Context(), db, org)
	sshHosts, _ = queries.ListSSHHosts(t.Context(), db, org)
	if len(reactors) != 0 || len(sshHosts) != 0 {
		t.Fatalf("wipe left %d reactors, %d ssh hosts", len(reactors), len(sshHosts))
	}
}
