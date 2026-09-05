package controlplane

import (
	"testing"

	"github.com/kontrolplane/konfig/internal/testdb"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// clearDispatchedState empties the table so a run does not inherit rows from the
// last one, and leaves it empty afterwards for the next.
func clearDispatchedState(t *testing.T, tracker *dispatchTracker) {
	t.Helper()
	states, err := queries.LoadDispatchedStates(tracker.db)
	if err != nil {
		t.Fatalf("loading dispatched states: %v", err)
	}
	for agentId := range states {
		if err := queries.DeleteDispatchedState(tracker.db, agentId); err != nil {
			t.Fatalf("clearing %s: %v", agentId, err)
		}
	}
}

// This is the reason the baseline is persisted at all. Held only in memory, a
// controlplane restart leaves every agent's baseline unknown, and the first
// config change after a deploy sends the full state to the whole fleet at once -
// exactly when a fleet can least afford it.
func TestTheBaselineSurvivesARestart(t *testing.T) {

	db := testdb.Open(t)

	before := newDispatchTracker()
	before.restore(db)
	clearDispatchedState(t, before)
	t.Cleanup(func() { clearDispatchedState(t, before) })

	dispatched := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
		Files:    []types.File{{Name: "nginx_conf", Path: "/etc/nginx/nginx.conf", Content: "worker_processes 4;"}},
	}
	before.set("web-01", dispatched)

	// The restart: a tracker that has never seen a dispatch, reading what the
	// last process wrote.
	after := newDispatchTracker()
	after.restore(db)

	state, known := after.get("web-01")
	if !known {
		t.Fatal("the baseline did not survive the restart, so the next converge sends everything to everyone")
	}
	if len(state.Packages) != 1 || state.Packages[0].Name != "nginx" {
		t.Errorf("packages came back as %+v", state.Packages)
	}
	if len(state.Files) != 1 || state.Files[0].Content != "worker_processes 4;" {
		t.Errorf("the file's content did not round-trip: %+v", state.Files)
	}

	// A resource that round-trips to something *different* is worse than one that
	// is lost: it reads as a change on every converge, so the agent is sent it
	// forever and the partial diff never settles.
	if len(diffChanges(t, dispatched, state)) != 0 {
		t.Errorf("the restored baseline differs from what was dispatched: %v", diffChanges(t, dispatched, state))
	}
}

// Deregistering an agent has to reach the table too. Deleted from the map alone,
// a restart brings the baseline back, and a host rebuilt under the same id is
// then sent the delta against a state that is no longer on its disk.
func TestForgettingAnAgentSurvivesARestart(t *testing.T) {

	db := testdb.Open(t)

	before := newDispatchTracker()
	before.restore(db)
	clearDispatchedState(t, before)
	t.Cleanup(func() { clearDispatchedState(t, before) })

	before.set("web-01", types.DesiredState{Packages: []types.Package{{Name: "nginx"}}})
	before.forget("web-01")

	after := newDispatchTracker()
	after.restore(db)

	if _, known := after.get("web-01"); known {
		t.Error("a deregistered agent's baseline came back after a restart")
	}
}

// A baseline written before the field rename has to read back as the current
// spelling. Decoded as an empty field instead, every git resource in the fleet
// would look changed on the first converge after the upgrade - which is the
// fleet-wide dispatch the persistence exists to prevent, arriving through the
// mechanism meant to prevent it.
func TestABaselineWrittenBeforeTheRenameStillReadsBack(t *testing.T) {

	db := testdb.Open(t)

	tracker := newDispatchTracker()
	tracker.restore(db)
	clearDispatchedState(t, tracker)
	t.Cleanup(func() { clearDispatchedState(t, tracker) })

	// Written the way an older controlplane wrote it: `rev` rather than `revision`.
	if _, err := db.Exec(
		`INSERT INTO dispatched_state (agent_id, state) VALUES ($1, $2)`,
		"web-01", `{"gits":[{"name":"app","repository":"https://example.com/app.git","path":"/srv/app","rev":"v1.2.3"}]}`,
	); err != nil {
		t.Fatalf("seeding a legacy row: %v", err)
	}

	after := newDispatchTracker()
	after.restore(db)

	state, known := after.get("web-01")
	if !known {
		t.Fatal("the legacy baseline did not load")
	}
	if len(state.Gits) != 1 {
		t.Fatalf("gits = %+v, want the one seeded", state.Gits)
	}
	if state.Gits[0].Revision != "v1.2.3" {
		t.Errorf("revision = %q, want the pre-rename `rev` to have been accepted", state.Gits[0].Revision)
	}
}

// diffChanges reports what a plan would call different between two states, which
// is the same comparison the partial converge uses to decide what to send.
func diffChanges(t *testing.T, before, after types.DesiredState) []string {
	t.Helper()
	changed := []string{}
	changes, _ := diffStates(before, after)
	for _, change := range changes {
		changed = append(changed, change.Id+":"+change.Action)
	}
	return changed
}
