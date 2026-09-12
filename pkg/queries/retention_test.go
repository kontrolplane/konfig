package queries

import (
	"database/sql"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The retention sweep is the only query in this package that destroys an
// operator's history, and it runs unattended on an hourly tick. Nobody is
// watching when it fires, so the tests below are about the two ways it can be
// wrong in a way nobody notices: deleting a row it had no business deleting, and
// leaving behind the rows it exists to bound.
//
// Every case fixes the clock relative to a base rather than using time.Now, so
// "older than the cutoff" is a property of the fixture rather than of how long
// the test took to run.

// retentionSchema seeds one organisation, one agent, and the four tables the
// sweep prunes, at ages either side of a cutoff. It returns the cutoff.
//
// The agent matters: since migration 0019 a task belongs to an agents row, so a
// fixture that invents an agent id is refused rather than pruned.
func retentionSchema(t *testing.T, schema string) (*sql.DB, uuid.UUID, time.Time) {
	t.Helper()

	db := testDB(t, schema)
	org := newOrg(t, db, "acme")
	newAgent(t, db, "web-01", org)

	return db, org, time.Now().UTC().Add(-30 * 24 * time.Hour)
}

func insertTask(t *testing.T, db *sql.DB, id, agentId string, createdAt time.Time) {
	t.Helper()

	_, err := db.Exec(
		`INSERT INTO tasks (id, agent_id, task_type, status, created_at) VALUES ($1, $2, 'state', 'completed', $3)`,
		id, agentId, createdAt,
	)
	if err != nil {
		t.Fatalf("inserting task %q: %v", id, err)
	}
}

func insertJob(t *testing.T, db *sql.DB, id string, org uuid.UUID, createdAt time.Time) {
	t.Helper()

	_, err := db.Exec(
		`INSERT INTO jobs (id, organisation_id, function, targets, created_at) VALUES ($1, $2, 'ping', 1, $3)`,
		id, org, createdAt,
	)
	if err != nil {
		t.Fatalf("inserting job %q: %v", id, err)
	}
}

func insertRun(t *testing.T, db *sql.DB, org uuid.UUID, name string, createdAt time.Time) {
	t.Helper()

	_, err := db.Exec(
		`INSERT INTO orchestration_runs (organisation_id, orchestration_id, name, status, created_at)
		 VALUES ($1, gen_random_uuid(), $2, 'completed', $3)`,
		org, name, createdAt,
	)
	if err != nil {
		t.Fatalf("inserting orchestration run %q: %v", name, err)
	}
}

func insertAuditAt(t *testing.T, db *sql.DB, org uuid.UUID, action string, createdAt time.Time) {
	t.Helper()

	_, err := db.Exec(
		`INSERT INTO audit_log (organisation_id, actor_kind, action, outcome, created_at)
		 VALUES ($1, 'system', $2, 'success', $3)`,
		org, action, createdAt,
	)
	if err != nil {
		t.Fatalf("inserting audit entry %q: %v", action, err)
	}
}

// The sweep prunes exactly the four append-only tables named in its doc comment,
// and it prunes them by age rather than by anything else. A row on each side of
// the cutoff in every table is the smallest fixture that can tell an over-eager
// sweep from a correct one.
func TestPruneOldRecordsRemovesOnlyAgedHistory(t *testing.T) {

	db, org, cutoff := retentionSchema(t, "konfig_queries_retention_test")

	old, recent := cutoff.Add(-time.Hour), cutoff.Add(time.Hour)

	insertTask(t, db, "task-old", "web-01", old)
	insertTask(t, db, "task-recent", "web-01", recent)
	insertJob(t, db, "job-old", org, old)
	insertJob(t, db, "job-recent", org, recent)
	insertRun(t, db, org, "run-old", old)
	insertRun(t, db, org, "run-recent", recent)
	insertAuditAt(t, db, org, "run.command", old)
	insertAuditAt(t, db, org, "agent.converge", recent)

	pruned, err := PruneOldRecords(t.Context(), db, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	if pruned != 4 {
		t.Errorf("pruned %d rows, want the four aged ones (one per table)", pruned)
	}

	survivors := map[string]struct {
		query string
		want  string
	}{
		"tasks":              {`SELECT id FROM tasks`, "task-recent"},
		"jobs":               {`SELECT id FROM jobs`, "job-recent"},
		"orchestration_runs": {`SELECT name FROM orchestration_runs`, "run-recent"},
		"audit_log":          {`SELECT action FROM audit_log`, "agent.converge"},
	}
	for table, expectation := range survivors {
		t.Run(table, func(t *testing.T) {
			rows, err := db.Query(expectation.query)
			if err != nil {
				t.Fatal(err)
			}
			defer rows.Close()

			var left []string
			for rows.Next() {
				var value string
				if err := rows.Scan(&value); err != nil {
					t.Fatal(err)
				}
				left = append(left, value)
			}
			if len(left) != 1 || left[0] != expectation.want {
				t.Errorf("%s holds %v, want only %q: the sweep either kept an aged row or took a live one", table, left, expectation.want)
			}
		})
	}
}

// The predicate is `created_at < cutoff`, so a row written at exactly the horizon
// survives. It is one row in a sweep of thousands, but the boundary is where a
// `<=` typo hides: every test with a comfortable margin passes either way, and
// the operator who notices is the one whose last surviving converge report was
// the one they went looking for.
func TestPruneOldRecordsKeepsTheRowOnTheHorizon(t *testing.T) {

	db, org, cutoff := retentionSchema(t, "konfig_queries_retention_boundary_test")

	insertTask(t, db, "task-before", "web-01", cutoff.Add(-time.Microsecond))
	insertTask(t, db, "task-at", "web-01", cutoff)
	insertTask(t, db, "task-after", "web-01", cutoff.Add(time.Microsecond))
	insertJob(t, db, "job-at", org, cutoff)
	insertRun(t, db, org, "run-at", cutoff)
	insertAuditAt(t, db, org, "run.command", cutoff)

	pruned, err := PruneOldRecords(t.Context(), db, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	if pruned != 1 {
		t.Errorf("pruned %d rows, want only the one strictly older than the cutoff", pruned)
	}

	if countRows(t, db, `SELECT COUNT(*) FROM tasks WHERE id = 'task-at'`) != 1 {
		t.Error("a task written at exactly the cutoff was deleted: the horizon is exclusive")
	}
	if countRows(t, db, `SELECT COUNT(*) FROM tasks WHERE id = 'task-before'`) != 0 {
		t.Error("a task a microsecond older than the cutoff survived")
	}
	for table, name := range map[string]string{"jobs": "job-at", "orchestration_runs": "run-at"} {
		if countRows(t, db, `SELECT COUNT(*) FROM `+table) != 1 {
			t.Errorf("%s lost %q, which sits exactly on the horizon", table, name)
		}
	}
	if countRows(t, db, `SELECT COUNT(*) FROM audit_log`) != 1 {
		t.Error("audit_log lost the entry sitting exactly on the horizon")
	}
}

// Everything the sweep is not allowed to touch. Desired state, profiles, values,
// files, schedules, the agents themselves and the ledgers keyed by them are
// configuration and current state, not history: they have no age at which they
// stop being true, and a sweep that reached them would silently unconfigure a
// fleet on its next hourly tick.
func TestPruneOldRecordsLeavesConfigurationAndStateAlone(t *testing.T) {

	db, org, cutoff := retentionSchema(t, "konfig_queries_retention_keeps_test")

	ancient := cutoff.Add(-365 * 24 * time.Hour)

	if _, err := db.Exec(`INSERT INTO desired_state (agent_id, resources) VALUES ('web-01', '{}')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO dispatched_state (agent_id, state) VALUES ('web-01', '{}')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO orphaned_state (agent_id, resource_id, kind) VALUES ('web-01', 'file.motd', 'file')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO agent_inventory (agent_id, organisation_id, ecosystem, package, version, collected_at)
		 VALUES ('web-01', $1, 'Debian:12', 'curl', '7.88.1-10', $2)`, org, ancient); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO profiles (organisation_id, name, document, created_at) VALUES ($1, 'base', '', $2)`, org, ancient); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO values (organisation_id, name, created_at) VALUES ($1, 'defaults', $2)`, org, ancient); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO files (organisation_id, name, hash, size, content, created_at) VALUES ($1, 'motd', 'h', 1, 'x', $2)`, org, ancient); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO schedules (organisation_id, name, cron, kind, created_at) VALUES ($1, 'nightly', '0 3 * * *', 'run', $2)`, org, ancient); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(
		`INSERT INTO orchestrations (organisation_id, name, created_at) VALUES ($1, 'rollout', $2)`, org, ancient); err != nil {
		t.Fatal(err)
	}

	if _, err := PruneOldRecords(t.Context(), db, cutoff); err != nil {
		t.Fatal(err)
	}

	untouched := []string{
		"agents", "desired_state", "dispatched_state", "orphaned_state", "agent_inventory",
		"profiles", "values", "files", "schedules", "orchestrations", "organisations",
	}
	for _, table := range untouched {
		if got := countRows(t, db, `SELECT COUNT(*) FROM `+table); got != 1 {
			t.Errorf("%s holds %d rows after a sweep, want its one untouched row: retention prunes history, not configuration", table, got)
		}
	}
}

// task_states is the deduplication table, and it cannot be pruned by age: one row
// can be the state of a converge from an hour ago and of three thousand from last
// year. What makes it garbage is that no task references it any more, which only
// becomes true as the sweep deletes tasks - so it is collected in the same sweep,
// after them.
//
// Without this the deduplication would just move the unbounded growth from tasks
// into the table added to bound it. Over-collecting is the opposite failure: a
// state a surviving task still points at is that task's whole payload, and
// deleting it would either break the foreign key or leave a converge report that
// can no longer say what it converged to.
func TestPruneOldRecordsCollectsUnreferencedTaskStates(t *testing.T) {

	db, _, cutoff := retentionSchema(t, "konfig_queries_retention_states_test")

	for _, hash := range []string{"kept", "orphaned", "never-referenced"} {
		if _, err := db.Exec(`INSERT INTO task_states (hash, state) VALUES ($1, '{"a":1}')`, hash); err != nil {
			t.Fatal(err)
		}
	}

	insertTask(t, db, "task-recent", "web-01", cutoff.Add(time.Hour))
	insertTask(t, db, "task-old", "web-01", cutoff.Add(-time.Hour))
	if _, err := db.Exec(`UPDATE tasks SET state_hash = 'kept' WHERE id = 'task-recent'`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`UPDATE tasks SET state_hash = 'orphaned' WHERE id = 'task-old'`); err != nil {
		t.Fatal(err)
	}

	pruned, err := PruneOldRecords(t.Context(), db, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	if pruned != 3 {
		t.Errorf("pruned %d rows, want 3: the aged task and the two states nothing points at", pruned)
	}

	if countRows(t, db, `SELECT COUNT(*) FROM task_states WHERE hash = 'kept'`) != 1 {
		t.Error("the state a surviving task still references was collected: its converge report can no longer say what it converged to")
	}
	if countRows(t, db, `SELECT COUNT(*) FROM task_states WHERE hash = 'orphaned'`) != 0 {
		t.Error("the state whose last task was pruned survived: growth moves from tasks into the table meant to bound it")
	}
	if countRows(t, db, `SELECT COUNT(*) FROM task_states WHERE hash = 'never-referenced'`) != 0 {
		t.Error("a state no task ever referenced survived the sweep")
	}
}

// A sweep on an empty deployment, and a sweep run twice. The tick is hourly and
// unconditional, so most of the time there is nothing to do; that has to be a
// zero rather than an error, and the second sweep over the same horizon has to
// find nothing left rather than reporting the same deletions again.
func TestPruneOldRecordsIsIdempotentAndSafeOnAnEmptySchema(t *testing.T) {

	db, org, cutoff := retentionSchema(t, "konfig_queries_retention_idempotent_test")

	pruned, err := PruneOldRecords(t.Context(), db, cutoff)
	if err != nil {
		t.Fatalf("sweeping an empty schema: %v", err)
	}
	if pruned != 0 {
		t.Errorf("pruned %d rows from an empty schema", pruned)
	}

	insertTask(t, db, "task-old", "web-01", cutoff.Add(-time.Hour))
	insertJob(t, db, "job-old", org, cutoff.Add(-time.Hour))

	if pruned, err = PruneOldRecords(t.Context(), db, cutoff); err != nil {
		t.Fatal(err)
	}
	if pruned != 2 {
		t.Fatalf("first sweep pruned %d rows, want 2", pruned)
	}

	if pruned, err = PruneOldRecords(t.Context(), db, cutoff); err != nil {
		t.Fatal(err)
	}
	if pruned != 0 {
		t.Errorf("second sweep over the same horizon pruned %d rows, want 0", pruned)
	}
}

// The sweep is deployment-wide on purpose: RETENTION_DAYS is one setting for the
// whole controlplane, and there is no caller with an organisation. A future
// change that scopes it would quietly stop pruning every tenant but one, so this
// pins that it reaches all of them.
func TestPruneOldRecordsSweepsEveryOrganisation(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_retention_tenants_test")
	cutoff := time.Now().UTC().Add(-30 * 24 * time.Hour)
	old := cutoff.Add(-time.Hour)

	insertJob(t, db, "job-mine", mine, old)
	insertJob(t, db, "job-theirs", theirs, old)
	insertAuditAt(t, db, mine, "run.command", old)
	insertAuditAt(t, db, theirs, "run.command", old)

	pruned, err := PruneOldRecords(t.Context(), db, cutoff)
	if err != nil {
		t.Fatal(err)
	}
	if pruned != 4 {
		t.Errorf("pruned %d rows, want both organisations' four", pruned)
	}
	if got := countRows(t, db, `SELECT COUNT(*) FROM jobs`); got != 0 {
		t.Errorf("%d jobs survived: the sweep left an organisation out", got)
	}
}

// Retention compares a Go time.Time - a timestamptz - against these columns, so
// a naive one makes Postgres reinterpret the stored value in whatever TimeZone
// the connecting session holds, and the same sweep deletes a different set of
// rows for two different callers. Migration 0022 is what converted them; this is
// the assertion that says so.
func TestPrunedColumnsCarryTheirOffset(t *testing.T) {

	db := testDB(t, "konfig_queries_retention_types_test")

	for _, table := range []string{"tasks", "jobs", "orchestration_runs", "audit_log"} {
		t.Run(table, func(t *testing.T) {
			var dataType string
			err := db.QueryRow(`
				SELECT data_type FROM information_schema.columns
				WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'created_at'`,
				table).Scan(&dataType)
			if err != nil {
				t.Fatal(err)
			}
			if dataType != "timestamp with time zone" {
				t.Errorf("%s.created_at is %q: the retention cutoff would be reinterpreted per session", table, dataType)
			}
		})
	}
}
