package storage

import (
	"database/sql"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"

	_ "github.com/jackc/pgx/v5/stdlib"
)

// Referential integrity for the operational tables, as migration 0019 defines it.
//
// Before it, what kept agents and everything keyed by an agent consistent was
// four delete calls in the deregistration handler, three of which log their error
// and carry on outside the transaction that removed the agent. A transient
// failure there leaks rows that nothing will ever read again and nothing reports:
// an inventory attributing packages to a host that no longer exists, an orphan
// ledger for a machine nobody can converge. The cascades move that guarantee into
// the database, and these tests are what says it arrived - the handler can be
// rewritten, and the guarantee still holds.

// cascadeDB migrates a throwaway schema, so these tests can add and delete rows
// freely without touching anything else sharing KONFIG_TEST_DATABASE_URL.
// Pinned to one connection so SET search_path holds for every later query.
func cascadeDB(t *testing.T, schema string) *sql.DB {
	t.Helper()

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the postgres cascade tests")
	}

	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	db.SetMaxOpenConns(1)

	for _, statement := range []string{
		"DROP SCHEMA IF EXISTS " + schema + " CASCADE",
		"CREATE SCHEMA " + schema,
		"SET search_path TO " + schema,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() { db.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	if err := Migrate(db); err != nil {
		t.Fatalf("migrating: %v", err)
	}
	return db
}

func rowCount(t *testing.T, db *sql.DB, table string) int {
	t.Helper()

	var total int
	if err := db.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&total); err != nil {
		t.Fatalf("counting %s: %v", table, err)
	}
	return total
}

// Deregistering a host removes everything the controlplane holds about it, and
// the one thing it deliberately keeps.
//
// agent_identities is the enrolment ledger, and it is excluded from the cascade
// on purpose: revoking an enrolment is an explicit act. If deleting an agent took
// its identity too, a removed host could re-enrol under the same id and be
// quietly readmitted with a fresh credential - which is the readmission the
// ledger exists to make impossible.
func TestDeletingAnAgentSweepsEverythingKeyedByIt(t *testing.T) {

	db := cascadeDB(t, "konfig_agent_cascade_test")

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('acme') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}

	if _, err := db.Exec(
		`INSERT INTO agents (id, name, status, last_seen, organisation_id) VALUES ('web-01', 'web-01', 'online', now(), $1)`, org,
	); err != nil {
		t.Fatal(err)
	}

	seed := []struct {
		table     string
		statement string
	}{
		{"tasks", `INSERT INTO tasks (id, agent_id, task_type, status) VALUES ('t-1', 'web-01', 'state', 'completed')`},
		{"desired_state", `INSERT INTO desired_state (agent_id, resources) VALUES ('web-01', '{}')`},
		{"dispatched_state", `INSERT INTO dispatched_state (agent_id, state) VALUES ('web-01', '{}')`},
		{"orphaned_state", `INSERT INTO orphaned_state (agent_id, resource_id, kind) VALUES ('web-01', 'file.motd', 'file')`},
		{"agent_inventory", `INSERT INTO agent_inventory (agent_id, organisation_id, ecosystem, package, version) VALUES ('web-01', '` + org.String() + `', 'Debian:12', 'curl', '7.88.1-10')`},
		{"agent_identities", `INSERT INTO agent_identities (agent_id, organisation_id, public_key) VALUES ('web-01', '` + org.String() + `', 'key')`},
	}
	for _, row := range seed {
		if _, err := db.Exec(row.statement); err != nil {
			t.Fatalf("seeding %s: %v", row.table, err)
		}
	}

	if _, err := db.Exec(`DELETE FROM agents WHERE id = 'web-01'`); err != nil {
		t.Fatalf("deleting the agent: %v", err)
	}

	for _, table := range []string{"tasks", "desired_state", "dispatched_state", "orphaned_state", "agent_inventory"} {
		if got := rowCount(t, db, table); got != 0 {
			t.Errorf("%s still holds %d rows for a deleted agent: a leak nothing will ever read again and nothing reports", table, got)
		}
	}

	if got := rowCount(t, db, "agent_identities"); got != 1 {
		t.Errorf("the enrolment ledger lost its entry when the agent went: a removed host could re-enrol under the same id and be readmitted")
	}
}

// Nothing agent-keyed can be written for an agent that was never registered. The
// cascade only bounds what already exists; this is what stops a new one being
// created, which is how the pre-0019 leaks got there in the first place.
func TestAgentKeyedRowsRequireAnAgent(t *testing.T) {

	db := cascadeDB(t, "konfig_agent_fk_test")

	var org uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('acme') RETURNING id`).Scan(&org); err != nil {
		t.Fatal(err)
	}

	cases := map[string]string{
		"tasks":            `INSERT INTO tasks (id, agent_id, task_type, status) VALUES ('t-1', 'never-registered', 'state', 'completed')`,
		"desired_state":    `INSERT INTO desired_state (agent_id, resources) VALUES ('never-registered', '{}')`,
		"dispatched_state": `INSERT INTO dispatched_state (agent_id, state) VALUES ('never-registered', '{}')`,
		"orphaned_state":   `INSERT INTO orphaned_state (agent_id, resource_id, kind) VALUES ('never-registered', 'file.motd', 'file')`,
		"agent_inventory":  `INSERT INTO agent_inventory (agent_id, organisation_id, ecosystem, package, version) VALUES ('never-registered', '` + org.String() + `', 'Debian:12', 'curl', '1')`,
	}
	for table, statement := range cases {
		t.Run(table, func(t *testing.T) {
			if _, err := db.Exec(statement); err == nil {
				t.Errorf("%s accepted a row for an agent that does not exist", table)
			}
		})
	}
}

// Deleting a tenant takes its fleet with it. An agent, a job, or an audit entry
// belonging to an organisation that is gone is unreachable through every
// org-scoped read in the API, so leaving it behind is storage nobody can see and
// nobody can delete.
func TestDeletingAnOrganisationSweepsItsFleet(t *testing.T) {

	db := cascadeDB(t, "konfig_org_cascade_test")

	var mine, theirs uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('mine') RETURNING id`).Scan(&mine); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('theirs') RETURNING id`).Scan(&theirs); err != nil {
		t.Fatal(err)
	}

	for _, org := range []uuid.UUID{mine, theirs} {
		agent := "agent-" + org.String()
		if _, err := db.Exec(
			`INSERT INTO agents (id, name, status, last_seen, organisation_id) VALUES ($1, $1, 'online', now(), $2)`, agent, org,
		); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(
			`INSERT INTO tasks (id, agent_id, task_type, status) VALUES ($1, $2, 'state', 'completed')`, "task-"+org.String(), agent,
		); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(
			`INSERT INTO jobs (id, organisation_id, function, targets) VALUES ($1, $2, 'ping', 1)`, "job-"+org.String(), org,
		); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(
			`INSERT INTO audit_log (organisation_id, actor_kind, action, outcome) VALUES ($1, 'system', 'run.command', 'success')`, org,
		); err != nil {
			t.Fatal(err)
		}
		if _, err := db.Exec(
			`INSERT INTO agent_identities (agent_id, organisation_id, public_key) VALUES ($1, $2, 'key')`, agent, org,
		); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := db.Exec(`DELETE FROM organisations WHERE id = $1`, mine); err != nil {
		t.Fatalf("deleting the organisation: %v", err)
	}

	// The identity cascade is the one exception to "an identity outlives its
	// agent": it does not outlive its *tenant*, because a credential that still
	// authorises after the organisation it belonged to is gone authorises
	// nothing anybody can reach.
	for _, table := range []string{"agents", "tasks", "jobs", "audit_log", "agent_identities"} {
		if got := rowCount(t, db, table); got != 1 {
			t.Errorf("%s holds %d rows, want only the surviving organisation's one", table, got)
		}
	}

	var survivor uuid.UUID
	if err := db.QueryRow(`SELECT organisation_id FROM agents`).Scan(&survivor); err != nil {
		t.Fatal(err)
	}
	if survivor != theirs {
		t.Errorf("the wrong organisation's agent survived: %s", survivor)
	}
}

// The two backends genuinely disagree, and pretending otherwise would hide it.
//
// Postgres refuses a task whose agent does not exist; Fake has no foreign keys
// and accepts one. Both then agree on every read - RecentStateTasks joins to
// agents, so the orphan is never returned either way, which is why this went
// unnoticed - but the write contract differs, and a test written against Fake can
// build a fixture postgres will reject at runtime. That is exactly how the
// converge-history fixture in this package broke when 0019 landed.
//
// Pinned rather than fixed: giving Fake referential integrity is a change to
// production behaviour in the memory-mode deployment, not a test decision.
func TestOrphanedTasksDivergeBetweenBackends(t *testing.T) {

	orphan := func() *types.Task {
		return &types.Task{Id: "orphan", AgentId: "never-registered", TaskType: "state", Status: types.TaskStatusCompleted}
	}

	t.Run("memory accepts it", func(t *testing.T) {
		memory := NewFake()
		if err := memory.CreateTask(t.Context(), orphan()); err != nil {
			t.Fatalf("Fake refused an orphaned task: %v", err)
		}
		tasks, err := memory.RecentStateTasks(t.Context(), "never-registered", 10)
		if err != nil {
			t.Fatal(err)
		}
		if len(tasks) != 0 {
			t.Errorf("Fake returned %d tasks for an agent that does not exist", len(tasks))
		}
	})

	t.Run("postgres refuses it", func(t *testing.T) {
		db := cascadeDB(t, "konfig_orphan_divergence_test")
		postgres := &Postgres{db: db}

		if err := postgres.CreateTask(t.Context(), orphan()); err == nil {
			t.Error("postgres accepted a task for an agent that does not exist; migration 0019's foreign key is missing")
		}
	})
}

// TestAHeartbeatThatCarriesNoOrganisationKeepsTheStoredOne pins the half of
// upsertAgentQuery that a heartbeat depends on.
//
// handleHeartbeat builds a fresh types.Agent on every full beat, and neither
// the name nor the organisation is guaranteed to be on it: authorizeAgent
// answers uuid.Nil whenever the presented token does not resolve to an
// organisation, and nullableUUID stores that as SQL NULL. With the conflict
// clause overwriting organisation_id unconditionally, a fleet still beating
// with a rotated token had every host's organisation set to NULL - so the
// hosts disappeared from their tenant's console (ListAgentsByOrganisation
// filters on it) and the next converge rendered no profile layers at all,
// because render.Ordered gates profile matching on a non-nil organisation.
//
// The second half matters too: a real organisation must still win, or a
// genuine move between tenants would stop working.
func TestAHeartbeatThatCarriesNoOrganisationKeepsTheStoredOne(t *testing.T) {

	db := cascadeDB(t, "konfig_agent_upsert_test")
	store := &Postgres{db: db}

	var acme, globex uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('acme') RETURNING id`).Scan(&acme); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('globex') RETURNING id`).Scan(&globex); err != nil {
		t.Fatal(err)
	}

	registered := &types.Agent{
		Id: "web-01", Name: "web-01", Status: types.AgentStatusOnline,
		LastSeen: time.Now(), OrganisationId: acme,
	}
	if err := store.CreateAgent(t.Context(), registered); err != nil {
		t.Fatal(err)
	}

	// The beat that used to blank it: no organisation, no name.
	beat := &types.Agent{
		Id: "web-01", Status: types.AgentStatusOnline, LastSeen: time.Now(),
	}
	if err := store.CreateAgent(t.Context(), beat); err != nil {
		t.Fatal(err)
	}

	after, err := store.GetAgent(t.Context(), "web-01")
	if err != nil {
		t.Fatal(err)
	}
	if after.OrganisationId != acme {
		t.Errorf("organisation = %v, want %v: a heartbeat that named no organisation blanked the stored one, which hides the host from its tenant and renders it no profiles", after.OrganisationId, acme)
	}
	if after.Name != "web-01" {
		t.Errorf("name = %q, want %q: a heartbeat that named no name blanked the stored one", after.Name, "web-01")
	}

	// And a real move still moves.
	moved := &types.Agent{
		Id: "web-01", Name: "web-01", Status: types.AgentStatusOnline,
		LastSeen: time.Now(), OrganisationId: globex,
	}
	if err := store.CreateAgent(t.Context(), moved); err != nil {
		t.Fatal(err)
	}
	if after, err = store.GetAgent(t.Context(), "web-01"); err != nil {
		t.Fatal(err)
	}
	if after.OrganisationId != globex {
		t.Errorf("organisation = %v, want %v: preserving on NULL must not stop a real move", after.OrganisationId, globex)
	}
}
