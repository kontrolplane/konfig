package controlplane

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/gorilla/mux"
	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/middlewares"
	"github.com/kontrolplane/konfig/pkg/types"
)

// A controlplane with scoping switched on. authDB only has to be non-nil: these
// routes read the organisation off the request claims and the agents out of
// storage, so none of them touches the database.
func scopedControlplane(t *testing.T, agents ...*types.Agent) *Controlplane {
	t.Helper()

	cp := NewControlplane(storage.NewFake(), nil)
	database, err := sql.Open("pgx", "postgres://konfig:konfig@127.0.0.1:1/konfig?connect_timeout=1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	cp.authDB = database

	for _, agent := range agents {
		if err := cp.storage.CreateAgent(t.Context(), agent); err != nil {
			t.Fatal(err)
		}
	}
	return cp
}

// asOrg builds a request carrying the claims the authentication middleware
// would have set for a member of that organisation.
func asOrg(method, target string, organisationId uuid.UUID) *http.Request {
	request := httptest.NewRequest(method, target, nil)
	ctx := context.WithValue(request.Context(), middlewares.OrganisationClaim, organisationId.String())
	return request.WithContext(ctx)
}

func agentIn(id string, organisationId uuid.UUID) *types.Agent {
	return &types.Agent{
		Id:             id,
		Name:           id,
		Status:         types.AgentStatusOnline,
		LastSeen:       time.Now(),
		OrganisationId: organisationId,
		Facts:          map[string]string{"role": "web"},
	}
}

// GET /agents returned the whole deployment: every tenant's hostnames, facts and
// online status to anyone with a session.
func TestListAgentsReturnsOnlyTheCallersOrganisation(t *testing.T) {

	mine, theirs := uuid.New(), uuid.New()
	cp := scopedControlplane(t, agentIn("mine-1", mine), agentIn("theirs-1", theirs))

	recorder := httptest.NewRecorder()
	cp.listAgents(recorder, asOrg(http.MethodGet, "/agents", mine))

	var got []*types.Agent
	if err := json.NewDecoder(recorder.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Id != "mine-1" {
		t.Fatalf("listAgents returned %d agents (%+v), want only mine-1", len(got), got)
	}
}

// The state route is the sharpest of the by-id leaks: a merged desired state
// carries files, commands, users and opened secret values, and an agent id is a
// hostname rather than a uuid, so it is guessable.
func TestAgentByIdRoutesRefuseAnotherOrganisation(t *testing.T) {

	mine, theirs := uuid.New(), uuid.New()
	cp := scopedControlplane(t, agentIn("theirs-1", theirs))

	routes := map[string]func(http.ResponseWriter, *http.Request){
		"state":    cp.getAgentState,
		"get":      cp.getAgent,
		"tasks":    cp.listAgentTasks,
		"profiles": cp.getAgentProfiles,
		"test":     cp.testAgent,
	}

	for name, handler := range routes {
		recorder := httptest.NewRecorder()
		request := mux.SetURLVars(asOrg(http.MethodGet, "/agents/theirs-1", mine), map[string]string{"id": "theirs-1"})

		handler(recorder, request)

		if recorder.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d, want 404 for an agent in another organisation", name, recorder.Code)
		}
	}
}

// The same id, asked for by its own organisation, still works: the scoping must
// not be a blanket refusal that happens to pass the leak test.
func TestAgentByIdRoutesAllowTheOwningOrganisation(t *testing.T) {

	mine := uuid.New()
	cp := scopedControlplane(t, agentIn("mine-1", mine))

	recorder := httptest.NewRecorder()
	request := mux.SetURLVars(asOrg(http.MethodGet, "/agents/mine-1", mine), map[string]string{"id": "mine-1"})

	cp.getAgent(recorder, request)

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 for the agent's own organisation", recorder.Code)
	}
}

// An agent that enrolled with the global token belongs to no organisation. It
// must not fall through to everybody: uuid.Nil == uuid.Nil is exactly the
// comparison a naive filter gets wrong.
//
// And a caller with no organisation claim sees nothing either, rather than
// matching every unassigned agent by the same nil-equals-nil accident.
func TestUnassignedAgentsAreVisibleToNoOrganisation(t *testing.T) {

	cp := scopedControlplane(t, agentIn("unassigned", uuid.Nil))

	recorder := httptest.NewRecorder()
	cp.listAgents(recorder, asOrg(http.MethodGet, "/agents", uuid.New()))

	var got []*types.Agent
	if err := json.NewDecoder(recorder.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 0 {
		t.Fatalf("an unassigned agent was visible to an organisation: %+v", got)
	}

	recorder = httptest.NewRecorder()
	cp.listAgents(recorder, asOrg(http.MethodGet, "/agents", uuid.Nil))

	got = nil
	if err := json.NewDecoder(recorder.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 0 {
		t.Fatalf("a claimless caller saw agents: %+v", got)
	}
}

// Memory mode has no organisations and every route is open by design; scoping
// must not quietly empty the fleet there.
func TestScopingIsOffWithoutAuthentication(t *testing.T) {

	cp := NewControlplane(storage.NewFake(), nil)
	if err := cp.storage.CreateAgent(t.Context(), agentIn("agent-1", uuid.Nil)); err != nil {
		t.Fatal(err)
	}

	recorder := httptest.NewRecorder()
	cp.listAgents(recorder, httptest.NewRequest(http.MethodGet, "/agents", nil))

	var got []*types.Agent
	if err := json.NewDecoder(recorder.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("memory mode returned %d agents, want the whole fleet", len(got))
	}
}

// The converge summary read a window across every agent in the deployment in one
// query, so it handed back other tenants' agent ids with their converge counts.
func TestConvergeSummaryCoversOnlyTheCallersAgents(t *testing.T) {

	mine, theirs := uuid.New(), uuid.New()
	cp := scopedControlplane(t, agentIn("mine-1", mine), agentIn("theirs-1", theirs))

	for _, agentId := range []string{"mine-1", "theirs-1"} {
		task := &types.Task{
			Id:        uuid.New().String(),
			AgentId:   agentId,
			TaskType:  "state",
			Status:    types.TaskStatusCompleted,
			Result:    "summary: 1 changed, 0 failed, 0 skipped, 0 unchanged",
			CreatedAt: time.Now(),
		}
		if err := cp.storage.CreateTask(t.Context(), task); err != nil {
			t.Fatal(err)
		}
	}

	recorder := httptest.NewRecorder()
	cp.agentsConvergeSummary(recorder, asOrg(http.MethodGet, "/agents/converge-summary", mine))

	got := map[string]any{}
	if err := json.NewDecoder(recorder.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if _, leaked := got["theirs-1"]; leaked {
		t.Errorf("converge summary carried another organisation's agent: %+v", got)
	}
}

// An agentless host has no agent row: its results ride under "ssh:<name>". A
// task filter written as "look the agent up" turns every SSH result into a 404
// for its own organisation, which is a scoping fix breaking a feature rather
// than closing a leak.
//
// authDB here points at a database that is not reachable, so the ssh_host
// lookup fails: the point is that it is *attempted* rather than
// short-circuited into "no such agent". A 404 would mean the agent path
// swallowed it. Memory mode keeps them readable, as before.
func TestSSHTasksAreNotMistakenForMissingAgents(t *testing.T) {

	mine := uuid.New()
	cp := scopedControlplane(t)
	task := &types.Task{Id: "t1", AgentId: "ssh:legacy-db-01", TaskType: "shell"}

	recorder := httptest.NewRecorder()
	if cp.taskInCallerOrg(recorder, asOrg(http.MethodGet, "/tasks/t1", mine), task) {
		t.Error("an unverifiable ssh host was admitted")
	}
	if recorder.Code == http.StatusNotFound {
		t.Errorf("status = 404: the ssh task was resolved as a missing agent rather than through its host")
	}

	open := NewControlplane(storage.NewFake(), nil)
	if !open.taskInCallerOrg(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/tasks/t1", nil), task) {
		t.Error("memory mode hid an ssh task")
	}
}

// Jobs record the organisation they were dispatched for so /jobs can filter at
// all; one recorded before the column existed belongs to nobody.
//
// Memory mode: no organisations, so every job stays visible.
func TestJobScoping(t *testing.T) {

	mine, theirs := uuid.New(), uuid.New()
	cp := scopedControlplane(t)

	cases := []struct {
		name string
		job  *types.Job
		want bool
	}{
		{"own organisation", &types.Job{Id: "a", OrganisationId: mine}, true},
		{"another organisation", &types.Job{Id: "b", OrganisationId: theirs}, false},
		{"recorded before the column existed", &types.Job{Id: "c"}, false},
	}

	for _, tc := range cases {
		if got := cp.jobInCallerOrg(asOrg(http.MethodGet, "/jobs", mine), tc.job); got != tc.want {
			t.Errorf("%s: visible = %v, want %v", tc.name, got, tc.want)
		}
	}

	open := NewControlplane(storage.NewFake(), nil)
	if !open.jobInCallerOrg(httptest.NewRequest(http.MethodGet, "/jobs", nil), &types.Job{Id: "a"}) {
		t.Error("memory mode hid a job")
	}
}

// An explicit agent list narrows the selector rather than replacing it: the
// selector language matches facts, so "these three hosts" had no spelling, and a
// list that widened the match would be worse than no list at all.
//
// agentIn gives every agent role=web; make one a database. The
// intersection: db-01 is named but is not role=web, web-02 is role=web but
// was not named.
func TestPrepareJobIntersectsNamedAgentsWithTheSelector(t *testing.T) {

	org := uuid.New()
	cp := scopedControlplane(t,
		agentIn("web-01", org),
		agentIn("web-02", org),
	)
	db := agentIn("db-01", org)
	db.Facts = map[string]string{"role": "db"}
	if err := cp.storage.CreateAgent(t.Context(), db); err != nil {
		t.Fatal(err)
	}

	webOnly := types.Selector{Requirements: []types.Requirement{
		{Fact: "role", Operator: types.OperatorEquals, Value: "web"},
	}}

	cases := []struct {
		name     string
		selector types.Selector
		agents   []string
		want     []string
	}{
		{"selector only", webOnly, nil, []string{"web-01", "web-02"}},
		{"ids only", types.Selector{}, []string{"web-01", "db-01"}, []string{"web-01", "db-01"}},
		{"both", webOnly, []string{"web-01", "db-01"}, []string{"web-01"}},
		{"an id that matches nothing", webOnly, []string{"absent"}, nil},
	}

	for _, tc := range cases {
		_, online, _, _, err := cp.prepareJob(t.Context(), org, tc.selector, tc.agents, "ping", nil, "", "")
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		got := []string{}
		for _, agent := range online {
			got = append(got, agent.Id)
		}
		sort.Strings(got)
		want := append([]string(nil), tc.want...)
		sort.Strings(want)
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Errorf("%s: targeted %v, want %v", tc.name, got, want)
		}
	}
}

// An automated fleet action was absent from /jobs entirely: fireReactor
// dispatched with an empty job id, so a reactor that converged forty hosts left
// forty loose task rows and no record that one rule caused them.
//
// The trigger reads the way the audit log's actor label does, so an entry
// in one can be found in the other. And it is visible through the same
// scoping every other job uses.
func TestAutomatedWorkGetsAJobNamingItsTrigger(t *testing.T) {

	org := uuid.New()
	cp := scopedControlplane(t, agentIn("web-01", org))

	jobId := cp.jobForTrigger(t.Context(), org, "converge", "reactor restart_nginx", "web-01")
	if jobId == "" {
		t.Fatal("no job was recorded for automated work")
	}

	job, err := cp.storage.GetJob(t.Context(), jobId)
	if err != nil {
		t.Fatal(err)
	}
	if job.Trigger != "reactor restart_nginx" {
		t.Errorf("trigger = %q, want the rule that caused it", job.Trigger)
	}
	if job.Function != "converge" || job.Targets != 1 {
		t.Errorf("job = %+v, want a one-agent converge", job)
	}
	if job.OrganisationId != org {
		t.Errorf("organisation = %v, want the reactor's", job.OrganisationId)
	}

	if !cp.jobInCallerOrg(asOrg(http.MethodGet, "/jobs", org), job) {
		t.Error("an automated job is invisible to its own organisation")
	}
}

// An operator's own run carries no trigger: the field says what caused a
// fan-out *when it was not a person*, and stamping "manual" on every run would
// make the interesting case harder to filter for rather than easier.
func TestOperatorRunsCarryNoTrigger(t *testing.T) {

	org := uuid.New()
	cp := scopedControlplane(t, agentIn("web-01", org))

	job, _, _, _, err := cp.prepareJob(t.Context(), org, types.Selector{}, nil, "ping", nil, "", "")
	if err != nil {
		t.Fatal(err)
	}
	if job.Trigger != "" {
		t.Errorf("trigger = %q, want empty for an operator's run", job.Trigger)
	}
}

// Cancelling a rolling run. `POST /run` had no cancellation path at all, so
// waves 2 through 10 of a wrong command landed regardless - and rolling out in
// batches is precisely what an operator does when they expect to be able to
// stop.
//
// Ten agents, two at a time. The dispatcher records what it was asked to
// send and cancels partway through, which is the real sequence: an operator
// watching the first wave land badly. The first wave has gone out; stop the
// rest. The wave in flight completes - konfig cannot recall work already
// sent - but nothing after it is dispatched. And the cancellation does not
// leak into the next run of the same id.
func TestCancelStopsTheNextWave(t *testing.T) {

	org := uuid.New()
	cp := scopedControlplane(t)

	agents := make([]*types.Agent, 0, 10)
	for i := 0; i < 10; i++ {
		agents = append(agents, agentIn(fmt.Sprintf("web-%02d", i), org))
	}

	jobId := "job-under-test"
	var dispatched int32
	dispatch := func(agent *types.Agent) (string, error) {
		if atomic.AddInt32(&dispatched, 1) == 2 {
			cp.cancelJob(jobId)
		}
		return "", errors.New("no bus in this test")
	}

	cp.runBatched(t.Context(), jobId, agents, 2, dispatch, nil)

	if got := atomic.LoadInt32(&dispatched); got != 2 {
		t.Errorf("dispatched %d agents, want only the wave already in flight (2)", got)
	}

	if cp.jobCancelled(jobId) {
		t.Error("the cancellation outlived the run")
	}
}

// A run nobody cancelled dispatches every wave, so the check cannot be a
// blanket stop.
func TestUncancelledRunsDispatchEveryWave(t *testing.T) {

	org := uuid.New()
	cp := scopedControlplane(t)

	agents := make([]*types.Agent, 0, 6)
	for i := 0; i < 6; i++ {
		agents = append(agents, agentIn(fmt.Sprintf("web-%02d", i), org))
	}

	var dispatched int32
	cp.runBatched(t.Context(), "job", agents, 2, func(*types.Agent) (string, error) {
		atomic.AddInt32(&dispatched, 1)
		return "", errors.New("no bus in this test")
	}, nil)

	if got := atomic.LoadInt32(&dispatched); got != 6 {
		t.Errorf("dispatched %d of 6 agents", got)
	}
}
