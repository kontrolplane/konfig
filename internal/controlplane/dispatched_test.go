package controlplane

import (
	"fmt"
	"sync"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// "No baseline" and "a baseline that is empty" are different answers and the
// tracker has to keep them apart. A never-converged agent must be sent its whole
// state; an agent whose baseline really is empty must be sent the diff. Collapse
// the two and the first case becomes a partial converge against nothing, which
// sends nothing - the host stays unconfigured and reports success.
func TestAnUnknownAgentReportsNoBaselineRatherThanAnEmptyOne(t *testing.T) {

	tracker := newDispatchTracker()

	if _, known := tracker.get("never-seen"); known {
		t.Error("an agent that has never been dispatched to reports a baseline")
	}

	tracker.set(t.Context(), "empty-01", types.DesiredState{})

	state, known := tracker.get("empty-01")
	if !known {
		t.Fatal("an agent dispatched an empty state reports no baseline")
	}
	if !state.IsEmpty() {
		t.Errorf("the empty baseline came back populated: %+v", state)
	}
}

// What was dispatched is what comes back, per agent. The partial diff is taken
// against this, so a baseline that answered for the wrong agent would send one
// host the delta between it and another - resources it never had, and none of
// the ones it did.
//
// And a second dispatch replaces the baseline rather than accumulating, or
// a resource the config stopped declaring would stay in the diff forever.
func TestTheBaselineIsPerAgent(t *testing.T) {

	tracker := newDispatchTracker()

	tracker.set(t.Context(), "web-01", types.DesiredState{Packages: []types.Package{{Name: "nginx", Ensure: "present"}}})
	tracker.set(t.Context(), "db-01", types.DesiredState{Packages: []types.Package{{Name: "postgres", Ensure: "present"}}})

	web, _ := tracker.get("web-01")
	if len(web.Packages) != 1 || web.Packages[0].Name != "nginx" {
		t.Errorf("web-01's baseline is %+v", web.Packages)
	}
	db, _ := tracker.get("db-01")
	if len(db.Packages) != 1 || db.Packages[0].Name != "postgres" {
		t.Errorf("db-01's baseline is %+v", db.Packages)
	}

	tracker.set(t.Context(), "web-01", types.DesiredState{Packages: []types.Package{{Name: "caddy", Ensure: "present"}}})
	if web, _ := tracker.get("web-01"); len(web.Packages) != 1 || web.Packages[0].Name != "caddy" {
		t.Errorf("the new dispatch did not replace the baseline: %+v", web.Packages)
	}
}

// Deregistering an agent drops its baseline, so a host that enrols again under
// the same id is sent everything rather than the delta against what it held
// before it left - which, on a rebuilt machine, is the delta against a state
// that is no longer on disk.
//
// Forgetting an agent that was never tracked is a no-op, not a panic: an
// agent can be deregistered before it ever converged.
func TestForgettingAnAgentSendsItEverythingNextTime(t *testing.T) {

	tracker := newDispatchTracker()
	tracker.set(t.Context(), "web-01", types.DesiredState{Packages: []types.Package{{Name: "nginx"}}})

	tracker.forget(t.Context(), "web-01")

	if _, known := tracker.get("web-01"); known {
		t.Error("a deregistered agent kept its baseline, so its next converge would be a partial one")
	}
	tracker.forget(t.Context(), "never-seen")
}

// Nothing here may require a database. The in-memory controlplane (tests, and
// the no-auth single-organisation mode) runs the whole dispatch path with a nil
// handle, and a persist attempt against one would take the converge down with
// it.
func TestTheTrackerRunsWithoutADatabase(t *testing.T) {

	tracker := newDispatchTracker()
	if tracker.db != nil {
		t.Fatal("a fresh tracker already holds a database handle")
	}

	tracker.set(t.Context(), "web-01", types.DesiredState{Files: []types.File{{Name: "motd", Path: "/etc/motd"}}})
	tracker.forget(t.Context(), "web-01")
}

// A converge fans out across the fleet, so these three run concurrently by
// design: the baseline is read and written from every agent's dispatch at once,
// and the drift sweep reads it while they do. Under -race this is what proves
// the lock covers every path rather than most of them.
//
// Every worker also reads a neighbour's baseline, the way the drift sweep
// reads across agents while their dispatches are writing.
func TestConcurrentDispatchesAreRaceFree(t *testing.T) {

	tracker := newDispatchTracker()

	var waiting sync.WaitGroup
	for worker := 0; worker < 8; worker++ {
		waiting.Add(1)
		go func(worker int) {
			defer waiting.Done()
			agentId := fmt.Sprintf("agent-%d", worker)
			for round := 0; round < 100; round++ {
				tracker.set(t.Context(), agentId, types.DesiredState{
					Packages: []types.Package{{Name: fmt.Sprintf("pkg-%d", round)}},
				})
				tracker.get(agentId)
				tracker.get(fmt.Sprintf("agent-%d", (worker+1)%8))
				if round%10 == 0 {
					tracker.forget(t.Context(), agentId)
				}
			}
		}(worker)
	}
	waiting.Wait()
}
