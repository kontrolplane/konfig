package storage

import (
	"database/sql"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"

	_ "github.com/jackc/pgx/v5/stdlib"
)

// seedConvergeHistory writes the fixture both storage backends are checked
// against: two agents with interleaved state and command tasks, one dry run, and
// the converge history of a third agent that has since been deregistered.
// Timestamps are distinct so the newest-first ordering is unambiguous.
// The fixture seeds agent-a oldest to newest, then agent-b, plus a dry run,
// which must never be returned since it reports only what would change, and the
// removed agent-gone, which neither backend returns.
//
// agent-gone used to be seeded as a task carrying an agent id that was never
// registered, modelling "the agent is gone but its history is still in the
// table". Migration 0019 made that state unreachable in postgres: tasks.agent_id
// is a foreign key onto agents with ON DELETE CASCADE, so the row is refused on
// insert and swept when the agent goes. The fixture therefore does what an
// operator does - register the host, let it converge, deregister it - and the
// guarantee under test becomes the real one: removing an agent takes its history
// with it, in the database rather than in a delete call somebody has to remember.
//
// Both backends land in the same place here, for different reasons: postgres
// cascades, and Fake's DeleteAgent walks its task map. They do *not* agree on
// what happens before the delete - Fake has no foreign keys, so it will happily
// accept a task for an agent that never existed where postgres now refuses one.
// That divergence is pinned by TestOrphanedTasksDivergeBetweenBackends below,
// rather than papered over here.
func seedConvergeHistory(t *testing.T, store Storage) {
	t.Helper()

	base := time.Now().UTC().Add(-time.Hour).Truncate(time.Millisecond)

	agents := []*types.Agent{
		{Id: "agent-a", Status: types.AgentStatusOnline, LastSeen: base},
		{Id: "agent-b", Status: types.AgentStatusOnline, LastSeen: base},
		{Id: "agent-gone", Status: types.AgentStatusOnline, LastSeen: base},
	}
	for _, agent := range agents {
		if err := store.CreateAgent(t.Context(), agent); err != nil {
			t.Fatalf("CreateAgent %s: %v", agent.Id, err)
		}
	}

	tasks := []*types.Task{
		{Id: "a-state-old", AgentId: "agent-a", TaskType: "state", Status: types.TaskStatusCompleted, Result: "file.motd: unchanged", CreatedAt: base},
		{Id: "a-command", AgentId: "agent-a", TaskType: "command", Status: types.TaskStatusCompleted, Result: "ok", CreatedAt: base.Add(time.Minute)},
		{Id: "a-state-mid", AgentId: "agent-a", TaskType: "state", Status: types.TaskStatusCompleted, Result: "file.motd: created", CreatedAt: base.Add(2 * time.Minute)},
		{Id: "a-state-test", AgentId: "agent-a", TaskType: "state", Status: types.TaskStatusCompleted, Payload: map[string]interface{}{"test": true}, Result: "file.motd: would change", CreatedAt: base.Add(3 * time.Minute)},
		{Id: "a-state-new", AgentId: "agent-a", TaskType: "state", Status: types.TaskStatusCompleted, Payload: map[string]interface{}{"test": false}, Result: "no-op: desired state unchanged since last converge (fast path)", CreatedAt: base.Add(4 * time.Minute)},
		{Id: "b-state", AgentId: "agent-b", TaskType: "state", Status: types.TaskStatusCompleted, Result: "package.nginx: installed", CreatedAt: base.Add(time.Minute)},
		{Id: "gone-state", AgentId: "agent-gone", TaskType: "state", Status: types.TaskStatusCompleted, Result: "file.x: created", CreatedAt: base.Add(5 * time.Minute)},
	}
	for _, task := range tasks {
		if err := store.CreateTask(t.Context(), task); err != nil {
			t.Fatalf("CreateTask %s: %v", task.Id, err)
		}
	}

	// The host is decommissioned. Its converge history must not outlive it: an
	// orphaned row is one nothing will ever read again and nothing reports.
	if err := store.DeleteAgent(t.Context(), "agent-gone"); err != nil {
		t.Fatalf("DeleteAgent agent-gone: %v", err)
	}
	if remaining, total, err := store.ListTasksByAgent(t.Context(), "agent-gone", 0, 0); err != nil {
		t.Fatalf("ListTasksByAgent agent-gone: %v", err)
	} else if len(remaining) != 0 || total != 0 {
		t.Errorf("%d of %d tasks outlived the agent they belong to: %v", len(remaining), total, taskIds(remaining))
	}
}

func taskIds(tasks []*types.Task) []string {
	ids := make([]string, 0, len(tasks))
	for _, task := range tasks {
		ids = append(ids, task.Id)
	}
	return ids
}

func equalIds(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

// TestMemoryRecentStateTasks pins the semantics both backends implement: state
// tasks only, dry runs skipped, newest first, at most limit per agent, grouped by
// agent, and nothing for an agent that no longer exists.
func TestMemoryRecentStateTasks(t *testing.T) {

	store := NewFake()
	seedConvergeHistory(t, store)

	fleet, err := store.RecentStateTasks(t.Context(), "", 2)
	if err != nil {
		t.Fatalf("RecentStateTasks: %v", err)
	}
	want := []string{"a-state-new", "a-state-mid", "b-state"}
	if got := taskIds(fleet); !equalIds(got, want) {
		t.Errorf("fleet window = %v, want %v", got, want)
	}

	single, err := store.RecentStateTasks(t.Context(), "agent-a", 10)
	if err != nil {
		t.Fatalf("RecentStateTasks(agent-a): %v", err)
	}
	want = []string{"a-state-new", "a-state-mid", "a-state-old"}
	if got := taskIds(single); !equalIds(got, want) {
		t.Errorf("agent-a window = %v, want %v", got, want)
	}

	empty, err := store.RecentStateTasks(t.Context(), "", 0)
	if err != nil {
		t.Fatalf("RecentStateTasks(limit 0): %v", err)
	}
	if len(empty) != 0 {
		t.Errorf("limit 0 returned %d tasks, want none", len(empty))
	}

	missing, err := store.RecentStateTasks(t.Context(), "agent-gone", 10)
	if err != nil {
		t.Fatalf("RecentStateTasks(agent-gone): %v", err)
	}
	if len(missing) != 0 {
		t.Errorf("deleted agent returned %d tasks, want none", len(missing))
	}
}

// TestMemoryReadsAreBounded checks the caps memory storage shares with the
// postgres LIMIT clauses, so a fixture built against memory cannot rely on reads
// postgres will truncate.
// The page is bounded but the total says how much is behind it, which is the
// difference between paging and truncating. The cap keeps the newest page
// rather than an arbitrary one, the second page continues where the first
// stopped with no row served twice and none skipped, and an offset past the end
// is an empty page rather than an error or a wrap.
func TestMemoryReadsAreBounded(t *testing.T) {

	store := NewFake()
	base := time.Now().Add(-24 * time.Hour)

	for i := 0; i < MaxTasksByAgent+10; i++ {
		store.CreateTask(t.Context(), &types.Task{
			Id:        fmt.Sprintf("task-%04d", i),
			AgentId:   "agent-a",
			TaskType:  "command",
			Status:    types.TaskStatusCompleted,
			CreatedAt: base.Add(time.Duration(i) * time.Second),
		})
	}
	for i := 0; i < MaxJobs+10; i++ {
		store.CreateJob(t.Context(), &types.Job{Id: fmt.Sprintf("job-%04d", i), Function: "ping", CreatedAt: base.Add(time.Duration(i) * time.Second)})
	}

	tasks, total, err := store.ListTasksByAgent(t.Context(), "agent-a", 0, 0)
	if err != nil {
		t.Fatalf("ListTasksByAgent: %v", err)
	}
	if len(tasks) != MaxTasksByAgent {
		t.Errorf("ListTasksByAgent returned %d tasks, want the %d cap", len(tasks), MaxTasksByAgent)
	}
	if total != MaxTasksByAgent+10 {
		t.Errorf("ListTasksByAgent total = %d, want every row counted", total)
	}
	if len(tasks) > 0 && tasks[0].Id != fmt.Sprintf("task-%04d", MaxTasksByAgent+9) {
		t.Errorf("ListTasksByAgent starts at %s, want the newest task", tasks[0].Id)
	}

	second, _, err := store.ListTasksByAgent(t.Context(), "agent-a", 5, 5)
	if err != nil {
		t.Fatalf("ListTasksByAgent page 2: %v", err)
	}
	if len(second) != 5 {
		t.Fatalf("second page has %d tasks, want 5", len(second))
	}
	if second[0].Id != fmt.Sprintf("task-%04d", MaxTasksByAgent+4) {
		t.Errorf("second page starts at %s, want the row after the first page", second[0].Id)
	}

	past, total, err := store.ListTasksByAgent(t.Context(), "agent-a", 10, MaxTasksByAgent+100)
	if err != nil {
		t.Fatalf("ListTasksByAgent past the end: %v", err)
	}
	if len(past) != 0 || total != MaxTasksByAgent+10 {
		t.Errorf("past the end: %d rows, total %d; want 0 rows and the real total", len(past), total)
	}

	jobs, jobTotal, err := store.ListJobs(t.Context(), ListJobsParams{})
	if err != nil {
		t.Fatalf("ListJobs: %v", err)
	}
	if len(jobs) != MaxJobs {
		t.Errorf("ListJobs returned %d jobs, want the %d cap", len(jobs), MaxJobs)
	}
	if jobTotal != MaxJobs+10 {
		t.Errorf("ListJobs total = %d, want every row counted", jobTotal)
	}
}

// TestPostgresRecentStateTasks runs the same fixture through postgres and
// asserts it agrees with the in-memory implementation row for row, so the two
// cannot drift. It also checks that migration 0008's indexes are present, since
// the lateral join in RecentStateTasks is only bounded if they are. Runs in a
// throwaway schema so it cannot collide with tests sharing
// KONFIG_TEST_DATABASE_URL, and is skipped when that is unset.
// It pins to one connection so SET search_path holds for every later query.
// LatestStateTasks shares the lateral shape, so it has to agree too, and the
// result text has to survive the round trip because the caller parses it.
func TestPostgresRecentStateTasks(t *testing.T) {

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the postgres storage test")
	}

	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)

	if _, err := db.Exec(`DROP SCHEMA IF EXISTS konfig_storage_test CASCADE`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE SCHEMA konfig_storage_test`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(`DROP SCHEMA IF EXISTS konfig_storage_test CASCADE`) })
	if _, err := db.Exec(`SET search_path TO konfig_storage_test, public`); err != nil {
		t.Fatal(err)
	}

	if err := Migrate(db); err != nil {
		t.Fatalf("migrating: %v", err)
	}

	for _, index := range []string{
		"tasks_job_id_created_at_idx",
		"tasks_agent_id_created_at_idx",
		"tasks_type_agent_id_created_at_idx",
		"tasks_created_at_idx",
		"tasks_open_created_at_idx",
		"jobs_created_at_idx",
	} {
		var exists bool
		err := db.QueryRow(`SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'konfig_storage_test' AND indexname = $1)`, index).Scan(&exists)
		if err != nil {
			t.Fatal(err)
		}
		if !exists {
			t.Errorf("index %s is missing: the history reads fall back to sequential scans", index)
		}
	}

	postgres := &Postgres{db: db}
	memory := NewFake()
	seedConvergeHistory(t, postgres)
	seedConvergeHistory(t, memory)

	cases := []struct {
		agentId string
		limit   int
	}{
		{"", 2},
		{"", 10},
		{"agent-a", 1},
		{"agent-a", 10},
		{"agent-gone", 10},
		{"", 0},
	}
	for _, testCase := range cases {
		fromPostgres, err := postgres.RecentStateTasks(t.Context(), testCase.agentId, testCase.limit)
		if err != nil {
			t.Fatalf("postgres RecentStateTasks(%q, %d): %v", testCase.agentId, testCase.limit, err)
		}
		fromMemory, err := memory.RecentStateTasks(t.Context(), testCase.agentId, testCase.limit)
		if err != nil {
			t.Fatalf("memory RecentStateTasks(%q, %d): %v", testCase.agentId, testCase.limit, err)
		}
		if got, want := taskIds(fromPostgres), taskIds(fromMemory); !equalIds(got, want) {
			t.Errorf("RecentStateTasks(%q, %d): postgres = %v, memory = %v", testCase.agentId, testCase.limit, got, want)
		}
	}

	latestPostgres, err := postgres.LatestStateTasks(t.Context())
	if err != nil {
		t.Fatalf("postgres LatestStateTasks: %v", err)
	}
	latestMemory, err := memory.LatestStateTasks(t.Context())
	if err != nil {
		t.Fatalf("memory LatestStateTasks: %v", err)
	}
	if got, want := taskIds(latestPostgres), taskIds(latestMemory); !equalIds(got, want) {
		t.Errorf("LatestStateTasks: postgres = %v, memory = %v", got, want)
	}
	if got := taskIds(latestPostgres); !equalIds(got, []string{"a-state-new", "b-state"}) {
		t.Errorf("LatestStateTasks = %v, want the newest state task per live agent", got)
	}

	tasks, err := postgres.RecentStateTasks(t.Context(), "agent-b", 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(tasks) != 1 || tasks[0].Result != "package.nginx: installed" {
		t.Errorf("agent-b task = %+v, want its converge report", tasks)
	}
}

// Job history was unsearchable in the two ways that matter: every read was a
// task query per job, and the questions an operator actually asks - "did this
// fail anywhere", "what did the nightly schedule do" - could not be asked at
// all. Both storages answer them the same way, which is what this pins.
// One fixture drives both implementations, because the filters live in SQL on
// one side and in Go on the other, which is exactly the shape that drifts. A
// task still running has not returned, so it counts as neither succeeded nor
// failed. Organisation scoping is in the query, so the total describes what the
// caller can actually page through. Trigger filtering is a prefix, so
// "schedule" finds every schedule's runs and a full trigger finds one, which is
// how "what did the nightly schedule do" is answered; the failed filter gives
// one row per job rather than per failed agent, answering "did this fail
// anywhere"; and the summaries are the roll-up that replaced a query per job.
func TestJobFilteringAndSummaries(t *testing.T) {

	stores := []Storage{NewFake()}
	if url := os.Getenv("KONFIG_TEST_DATABASE_URL"); url != "" {
		db, err := sql.Open("pgx", url)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { db.Close() })
		db.SetMaxOpenConns(1)
		schema := "konfig_jobfilter_test"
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
			t.Fatal(err)
		}
		stores = append(stores, &Postgres{db: db})
	}

	// The two tenants and the two hosts the fixture below refers to. They are
	// fixed outside the loop because postgres now needs them to exist as rows:
	// migration 0019 gave jobs.organisation_id and tasks.agent_id foreign keys, so
	// a fixture naming a uuid nobody created, or a host that never registered, is
	// refused rather than stored. Fake has no such constraint and needs nothing
	// seeded, which is the divergence TestOrphanedTasksDivergeBetweenBackends pins.
	mine, theirs := uuid.New(), uuid.New()

	for _, store := range stores {
		if postgres, ok := store.(*Postgres); ok {
			for _, org := range []uuid.UUID{mine, theirs} {
				if _, err := postgres.db.Exec(`INSERT INTO organisations (id, name) VALUES ($1, $2)`, org, "org-"+org.String()); err != nil {
					t.Fatal(err)
				}
			}
			for _, agent := range []string{"a", "b"} {
				if _, err := postgres.db.Exec(
					`INSERT INTO agents (id, name, status, last_seen, organisation_id) VALUES ($1, $1, 'online', now(), $2)`, agent, mine,
				); err != nil {
					t.Fatal(err)
				}
			}
		}

		base := time.Now().Add(-time.Hour)

		jobs := []*types.Job{
			{Id: "j-ok", OrganisationId: mine, Trigger: "", Function: "ping", Targets: 2, CreatedAt: base},
			{Id: "j-failed", OrganisationId: mine, Trigger: "schedule nightly", Function: "converge", Targets: 2, CreatedAt: base.Add(time.Minute)},
			{Id: "j-reactor", OrganisationId: mine, Trigger: "reactor restart_nginx", Function: "converge", Targets: 1, CreatedAt: base.Add(2 * time.Minute)},
			{Id: "j-theirs", OrganisationId: theirs, Trigger: "schedule nightly", Function: "ping", Targets: 1, CreatedAt: base.Add(3 * time.Minute)},
		}
		for _, job := range jobs {
			if err := store.CreateJob(t.Context(), job); err != nil {
				t.Fatal(err)
			}
		}

		tasks := []*types.Task{
			{Id: "t1", JobId: "j-ok", AgentId: "a", Status: types.TaskStatusCompleted},
			{Id: "t2", JobId: "j-ok", AgentId: "b", Status: types.TaskStatusCompleted},
			{Id: "t3", JobId: "j-failed", AgentId: "a", Status: types.TaskStatusFailed},
			{Id: "t4", JobId: "j-failed", AgentId: "b", Status: types.TaskStatusCompleted},
			{Id: "t5", JobId: "j-reactor", AgentId: "a", Status: types.TaskStatusRunning},
		}
		for _, task := range tasks {
			if err := store.CreateTask(t.Context(), task); err != nil {
				t.Fatal(err)
			}
		}

		listed, total, err := store.ListJobs(t.Context(), ListJobsParams{OrganisationId: mine})
		if err != nil {
			t.Fatal(err)
		}
		if len(listed) != 3 || total != 3 {
			t.Errorf("listed %d of %d, want this organisation's three", len(listed), total)
		}

		bySchedule, _, err := store.ListJobs(t.Context(), ListJobsParams{OrganisationId: mine, Trigger: "schedule"})
		if err != nil {
			t.Fatal(err)
		}
		if len(bySchedule) != 1 || bySchedule[0].Id != "j-failed" {
			t.Errorf("trigger filter = %+v, want only the scheduled job", bySchedule)
		}

		failed, failedTotal, err := store.ListJobs(t.Context(), ListJobsParams{OrganisationId: mine, FailedOnly: true})
		if err != nil {
			t.Fatal(err)
		}
		if len(failed) != 1 || failedTotal != 1 || failed[0].Id != "j-failed" {
			t.Errorf("failed filter = %+v (total %d), want only j-failed", failed, failedTotal)
		}

		summaries, err := store.JobSummaries(t.Context(), []string{"j-ok", "j-failed", "j-reactor"})
		if err != nil {
			t.Fatal(err)
		}
		if got := summaries["j-ok"]; got.Returned != 2 || got.Failed != 0 {
			t.Errorf("j-ok summary = %+v, want 2 returned and none failed", got)
		}
		if got := summaries["j-failed"]; got.Returned != 2 || got.Failed != 1 {
			t.Errorf("j-failed summary = %+v, want 2 returned and 1 failed", got)
		}
		if got := summaries["j-reactor"]; got.Returned != 0 || got.Failed != 0 {
			t.Errorf("j-reactor summary = %+v, want nothing returned yet", got)
		}
	}
}
