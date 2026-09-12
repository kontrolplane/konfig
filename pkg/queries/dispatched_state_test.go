package queries

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// dispatched_state is the partial-converge baseline: the last state each agent
// was actually sent. A converge diffs the freshly rendered state against it and
// dispatches only what changed, so a baseline that is wrong is not a slow
// converge, it is a converge that skips a resource that genuinely differs.
//
// It is loaded whole on startup, which is why the read is unscoped and returns a
// map rather than a list: the process has no organisation, and the diff happens
// per agent afterwards.

func stateWithFile(path string) types.DesiredState {
	return types.DesiredState{Files: []types.File{{Path: path}}}
}

// Saving, reloading, and overwriting. The overwrite is the whole mechanism: every
// converge replaces the baseline, and a save that appended instead would make the
// diff compare against something that was never dispatched.
func TestDispatchedStateIsReplacedOnEverySave(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_dispatched_state_test")
	newAgent(t, db, "web-01", mine)

	if err := SaveDispatchedState(t.Context(), db, "web-01", stateWithFile("/etc/motd")); err != nil {
		t.Fatal(err)
	}
	if err := SaveDispatchedState(t.Context(), db, "web-01", stateWithFile("/etc/issue")); err != nil {
		t.Fatal(err)
	}

	states, err := LoadDispatchedStates(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if len(states) != 1 {
		t.Fatalf("loaded %d baselines, want one per agent: %+v", len(states), states)
	}

	state := states["web-01"]
	if len(state.Files) != 1 || state.Files[0].Path != "/etc/issue" {
		t.Errorf("baseline = %+v, want only the most recent dispatch: a diff against a stale one skips a resource that really differs", state)
	}
}

// An agent dispatched an empty state - everything it declared was removed - has a
// baseline of nothing, which is different from having no baseline at all. The
// first means "we sent it nothing and it has nothing"; the second means "we have
// no idea", and the converge that follows has to send everything.
func TestDispatchedStateCanBeEmpty(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_dispatched_state_empty_test")
	newAgent(t, db, "web-01", mine)

	if err := SaveDispatchedState(t.Context(), db, "web-01", types.DesiredState{}); err != nil {
		t.Fatal(err)
	}

	states, err := LoadDispatchedStates(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if _, held := states["web-01"]; !held {
		t.Fatal("an empty dispatch left no baseline: the next converge cannot tell 'nothing was sent' from 'nothing is known'")
	}
	if len(states["web-01"].Files) != 0 {
		t.Errorf("baseline = %+v, want the empty state that was dispatched", states["web-01"])
	}
}

// Loading on a deployment where nothing has converged yet returns an empty map
// rather than nil, because the startup path indexes into it immediately.
func TestLoadDispatchedStatesOnAFreshDeployment(t *testing.T) {

	db, _, _ := twoOrgs(t, "konfig_queries_dispatched_state_fresh_test")

	states, err := LoadDispatchedStates(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if states == nil {
		t.Fatal("nil map: the startup path indexes into this before anything has converged")
	}
	if len(states) != 0 {
		t.Errorf("a fresh deployment holds %d baselines", len(states))
	}
}

// The load is deliberately unscoped - it seeds one in-memory baseline for the
// whole controlplane - and it is keyed by agent, so two organisations' agents
// come back side by side without either shadowing the other.
func TestLoadDispatchedStatesCoversEveryAgent(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_dispatched_state_all_test")
	newAgent(t, db, "ours-01", mine)
	newAgent(t, db, "theirs-01", theirs)

	if err := SaveDispatchedState(t.Context(), db, "ours-01", stateWithFile("/etc/ours")); err != nil {
		t.Fatal(err)
	}
	if err := SaveDispatchedState(t.Context(), db, "theirs-01", stateWithFile("/etc/theirs")); err != nil {
		t.Fatal(err)
	}

	states, err := LoadDispatchedStates(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if len(states) != 2 {
		t.Fatalf("loaded %d baselines, want both agents': %+v", len(states), states)
	}
	if states["ours-01"].Files[0].Path != "/etc/ours" || states["theirs-01"].Files[0].Path != "/etc/theirs" {
		t.Errorf("the baselines were crossed: %+v", states)
	}
}

// Deregistering forgets the baseline. Keeping it would mean a host re-enrolling
// under the same id gets a partial converge diffed against what the *previous*
// machine held, so a fresh install would be sent only the difference from a
// state it has never been in.
func TestDeleteDispatchedStateForgetsTheBaseline(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_dispatched_state_delete_test")
	newAgent(t, db, "web-01", mine)
	newAgent(t, db, "web-02", mine)

	for _, agent := range []string{"web-01", "web-02"} {
		if err := SaveDispatchedState(t.Context(), db, agent, stateWithFile("/etc/motd")); err != nil {
			t.Fatal(err)
		}
	}

	if err := DeleteDispatchedState(t.Context(), db, "web-01"); err != nil {
		t.Fatal(err)
	}

	states, err := LoadDispatchedStates(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if _, held := states["web-01"]; held {
		t.Error("the baseline outlived the deregistration: a replacement host would be sent a partial converge against a state it was never in")
	}
	if _, held := states["web-02"]; !held {
		t.Error("another agent's baseline went with it")
	}

	// Forgetting a baseline that is not there is a no-op rather than an error:
	// deregistration calls it unconditionally.
	if err := DeleteDispatchedState(t.Context(), db, "never-had-one"); err != nil {
		t.Errorf("deleting an absent baseline errored: %v", err)
	}
}

// Since migration 0019 the baseline cannot outlive its agent, and the database
// is what guarantees it rather than the delete call above. That call is one of
// three in the deregistration handler that log their error and carry on outside
// the transaction that removed the agent.
func TestDispatchedStateGoesWithItsAgent(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_dispatched_state_cascade_test")
	newAgent(t, db, "web-01", mine)

	if err := SaveDispatchedState(t.Context(), db, "web-01", stateWithFile("/etc/motd")); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`DELETE FROM agents WHERE id = 'web-01'`); err != nil {
		t.Fatal(err)
	}

	states, err := LoadDispatchedStates(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	if _, held := states["web-01"]; held {
		t.Error("a baseline outlived the agent it belongs to")
	}

	if err := SaveDispatchedState(t.Context(), db, "never-registered", stateWithFile("/etc/motd")); err == nil {
		t.Error("a baseline was stored for an agent that does not exist")
	}
}
