package sshfleet

import (
	"context"
	"database/sql"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/sshexec"
	"github.com/kontrolplane/konfig/pkg/types"
)

// recordingTasks stands in for the controlplane's store, keeping what a run
// recorded so the task's shape can be asserted.
type recordingTasks struct {
	mu      sync.Mutex
	created []types.Task
	updated []types.Task
}

func (r *recordingTasks) CreateTask(_ context.Context, task *types.Task) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.created = append(r.created, *task)
	return nil
}

func (r *recordingTasks) UpdateTask(_ context.Context, task *types.Task) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.updated = append(r.updated, *task)
	return nil
}

func (r *recordingTasks) last(t *testing.T) types.Task {
	t.Helper()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.updated) == 0 {
		t.Fatal("the run recorded no outcome")
	}
	return r.updated[len(r.updated)-1]
}

// event is one entry on the fleet event stream.
type event struct {
	category, name, agentId string
	data                    map[string]interface{}
}

// recordingFleet is the controlplane seen from an ssh run: it renders the state,
// takes the events, and scrubs the secrets.
type recordingFleet struct {
	state  types.DesiredState
	secret string
	events []event
}

func (f *recordingFleet) DesiredState(context.Context, *types.Agent) types.DesiredState {
	return f.state
}

func (f *recordingFleet) EmitEvent(category, name, agentId string, _ uuid.UUID, data map[string]interface{}) {
	f.events = append(f.events, event{category, name, agentId, data})
}

func (f *recordingFleet) Scrub(_, text string) string {
	if f.secret == "" {
		return text
	}
	return strings.ReplaceAll(text, f.secret, "[redacted]")
}

func host(name string) types.SSHHost {
	return types.SSHHost{Name: name, Address: "10.0.0.1", User: "root"}
}

// An agentless result has to aggregate into a job the same way an agent's does,
// which means a task under the job id, moved from running to a terminal status,
// and a job.returned event. Skip any part of that and a job containing ssh hosts
// never completes - it waits on a task that was never closed.
//
// SSH is deliberately unconfigured, so the run fails at the dial without
// touching the network. What is under test is the bookkeeping around it,
// which is identical either way.
func TestARunRecordsATaskAndReturnsToTheJob(t *testing.T) {

	tasks := &recordingTasks{}
	fleet := &recordingFleet{}
	runner := New(nil, fleet, tasks, sshexec.Config{}, "")

	organisationId := uuid.New()
	runner.Run(t.Context(), host("db-01"), "job-1", organisationId, "ping", nil)

	if len(tasks.created) != 1 {
		t.Fatalf("the run created %d tasks, want 1", len(tasks.created))
	}
	if started := tasks.created[0]; started.Status != types.TaskStatusRunning {
		t.Errorf("the task was created as %q, want running", started.Status)
	}

	finished := tasks.last(t)
	if finished.AgentId != "ssh:db-01" {
		t.Errorf("agent id = %q, want the ssh: prefix that keeps the two transports apart", finished.AgentId)
	}
	if finished.JobId != "job-1" {
		t.Errorf("job id = %q, so the result would not aggregate into the job", finished.JobId)
	}
	if finished.Status != types.TaskStatusFailed || finished.Error == "" {
		t.Errorf("an unreachable host did not fail the task with a reason: %+v", finished)
	}

	if len(fleet.events) != 1 {
		t.Fatalf("the run emitted %d events, want the job.returned", len(fleet.events))
	}
	returned := fleet.events[0]
	if returned.category != "job" || returned.name != "returned" {
		t.Errorf("emitted %s.%s, want job.returned", returned.category, returned.name)
	}
	if returned.agentId != "ssh:db-01" || returned.data["job_id"] != "job-1" {
		t.Errorf("the event does not identify the host and job: %+v", returned)
	}
	if returned.data["status"] != string(types.TaskStatusFailed) {
		t.Errorf("event status = %v, want it to match the task", returned.data["status"])
	}
}

// ping and command are both remote execution, but a job report has to tell them
// apart: one is a reachability check, the other ran something an operator typed.
func TestPingAndCommandRecordDifferentTaskTypes(t *testing.T) {

	for _, taskType := range []string{"ping", "shell"} {
		tasks := &recordingTasks{}
		runner := New(nil, &recordingFleet{}, tasks, sshexec.Config{}, "")

		runner.Run(t.Context(), host("db-01"), "job-1", uuid.New(), taskType, map[string]interface{}{"command": "uptime"})

		if got := tasks.last(t).TaskType; got != taskType {
			t.Errorf("recorded task type %q, want %q", got, taskType)
		}
	}
}

// A `command` an operator ran over ssh that echoed a secret used to put the
// plaintext straight into the task record, the database and the event stream,
// while the converge path beside it had been scrubbing all along. Every function
// on both transports goes through the scrubber now.
//
// A key path carrying the secret, so the dial's error text contains it.
func TestAFailedRunScrubsWhatItStores(t *testing.T) {

	fleet := &recordingFleet{secret: "hunter2"}
	tasks := &recordingTasks{}
	runner := New(nil, fleet, tasks, sshexec.Config{
		PrivateKeyPath: "/nonexistent/hunter2.pem",
		KnownHostsPath: "/nonexistent/known_hosts",
	}, "")

	runner.Run(t.Context(), host("db-01"), "job-1", uuid.New(), "shell", map[string]interface{}{"command": "echo hi"})

	finished := tasks.last(t)
	if finished.Status != types.TaskStatusFailed {
		t.Fatalf("the run did not fail as the fixture assumes: %+v", finished)
	}
	if strings.Contains(finished.Error, "hunter2") {
		t.Errorf("a secret reached the stored error: %q", finished.Error)
	}
	if !strings.Contains(finished.Error, "[redacted]") {
		t.Errorf("the error was not scrubbed at all, so the fixture proves nothing: %q", finished.Error)
	}
}

// An applier-backed function that cannot reach the host has to fail the task
// rather than record a silent success, and it must record the task type the
// agent transport would, so a job report reads the same whichever transport
// served the host.
func TestAnApplierTaskThatCannotDialFails(t *testing.T) {

	tasks := &recordingTasks{}
	runner := New(nil, &recordingFleet{}, tasks, sshexec.Config{
		PrivateKeyPath: "/nonexistent/key.pem",
		KnownHostsPath: "/nonexistent/known_hosts",
	}, "/nonexistent/konfig-agent")

	runner.Run(t.Context(), host("db-01"), "job-1", uuid.New(), "package", map[string]interface{}{"name": "nginx", "ensure": "present"})

	finished := tasks.last(t)
	if finished.TaskType != "package" {
		t.Errorf("task type = %q, want the same type an agent records", finished.TaskType)
	}
	if finished.Status != types.TaskStatusFailed || finished.Error == "" {
		t.Errorf("an unreachable host did not fail the task with a reason: %+v", finished)
	}
}

// A converge renders a state with its secrets open, so anything it hands back -
// the applier's output and, just as importantly, the error text - goes through
// the scrubber before it is stored. A task is readable in the console and over
// the API; a secret that reached one is a secret that leaked.
//
// A key path carrying the secret, so the dial's error text contains it: the
// point is that the failure path scrubs, not only the success path.
func TestAFailedConvergeScrubsWhatItStores(t *testing.T) {

	fleet := &recordingFleet{secret: "hunter2"}
	tasks := &recordingTasks{}
	runner := New(nil, fleet, tasks, sshexec.Config{
		PrivateKeyPath: "/nonexistent/hunter2.pem",
		KnownHostsPath: "/nonexistent/known_hosts",
	}, "")

	runner.Converge(t.Context(), host("db-01"), "job-1", uuid.New())

	finished := tasks.last(t)
	if finished.TaskType != "state" {
		t.Errorf("task type = %q, want state so it aggregates with an agent's converge", finished.TaskType)
	}
	if finished.Status != types.TaskStatusFailed {
		t.Fatalf("the converge did not fail as the fixture assumes: %+v", finished)
	}
	if strings.Contains(finished.Error, "hunter2") {
		t.Errorf("a secret reached the stored error: %q", finished.Error)
	}
	if !strings.Contains(finished.Error, "[redacted]") {
		t.Errorf("the error was not scrubbed at all, so the fixture proves nothing: %q", finished.Error)
	}
}

// SSH hosts sit out what they cannot serve rather than reporting failures.
// Matching a host to a function no transport runs would record a task per host
// that nothing ever answers.
//
// A handle that is never dialled: every case below returns before the
// query.
func TestFunctionsSSHCannotServeMatchNoHosts(t *testing.T) {

	runner := New(&sql.DB{}, nil, nil, sshexec.Config{
		PrivateKeyPath: "/tmp/key", KnownHostsPath: "/tmp/known_hosts",
	}, "/opt/konfig/konfig-agent")

	for _, function := range []string{"restart-the-world", "drain", ""} {
		if hosts := runner.Matching(t.Context(), uuid.New(), types.Selector{}, function); hosts != nil {
			t.Errorf("%q matched ssh hosts, but no ssh transport runs it: %v", function, hosts)
		}
	}
}

// Without an SSH identity there is nothing to dial with, so inventory hosts are
// not dispatched to at all. This is the default configuration - the controlplane
// runs fine without SSH - so a run that matched here would fail every job on
// every deployment that never set a key.
func TestUnconfiguredSSHMatchesNoHosts(t *testing.T) {

	full := sshexec.Config{PrivateKeyPath: "/tmp/key", KnownHostsPath: "/tmp/known_hosts"}

	for name, config := range map[string]sshexec.Config{
		"nothing set":      {},
		"key only":         {PrivateKeyPath: full.PrivateKeyPath},
		"known_hosts only": {KnownHostsPath: full.KnownHostsPath},
	} {
		runner := New(&sql.DB{}, nil, nil, config, "")
		if hosts := runner.Matching(t.Context(), uuid.New(), types.Selector{}, "ping"); hosts != nil {
			t.Errorf("%s: ssh hosts matched without a usable identity: %v", name, hosts)
		}
	}
}

// An organisation-less run matches nothing, since ssh inventory is scoped to an
// organisation and a nil id would otherwise ask for every host there is.
func TestMatchingRequiresAnOrganisation(t *testing.T) {

	runner := New(&sql.DB{}, nil, nil, sshexec.Config{
		PrivateKeyPath: "/tmp/key", KnownHostsPath: "/tmp/known_hosts",
	}, "")

	if hosts := runner.Matching(t.Context(), uuid.Nil, types.Selector{}, "ping"); hosts != nil {
		t.Errorf("a run with no organisation matched ssh hosts: %v", hosts)
	}
}

// A file with no source needs nothing resolved and must come through untouched,
// in order: the applier converges the list as given, and reordering it would
// change which of two files claiming a path wins.
func TestInlineFileSourcesLeavesSourcelessFilesAlone(t *testing.T) {

	runner := New(nil, nil, nil, sshexec.Config{}, "")

	state := types.DesiredState{Files: []types.File{
		{Name: "first", Path: "/a", Content: "one"},
		{Name: "second", Path: "/b", Content: "two"},
		{Name: "third", Path: "/c", Content: "three"},
	}}

	runner.InlineFileSources(t.Context(), uuid.New(), &state)

	if len(state.Files) != 3 {
		t.Fatalf("got %d files, want all three: %+v", len(state.Files), state.Files)
	}
	for index, want := range []string{"first", "second", "third"} {
		if state.Files[index].Name != want {
			t.Errorf("file %d is %q, want %q: the order changed", index, state.Files[index].Name, want)
		}
	}
	if state.Files[0].Content != "one" {
		t.Errorf("content was rewritten: %q", state.Files[0].Content)
	}
}
