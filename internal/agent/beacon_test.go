package agent

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// A beacon is edge-triggered and confirmed: the first observation only takes a
// baseline, an unchanged reading stays silent, and a change has to hold for two
// consecutive polls before it emits.
//
// The confirmation is what makes the loop safe to point at a real host. Edge
// triggering alone still fires on every edge, and a crash-looping service or a
// disk hovering at its threshold produce a genuine edge on every poll - so the
// fleet converged itself in a loop that nothing slowed.
func TestBeaconFileTransition(t *testing.T) {

	beacon := types.Beacon{Name: "f", Type: "file", Path: "/etc/x"}
	state := &beaconState{}

	if event, _ := state.transition(beacon, beaconObservation{fileSig: "1:100"}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{fileSig: "1:100"}); event != "" {
		t.Errorf("unchanged file emitted %q, want no event", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{fileSig: "2:200"}); event != "" {
		t.Errorf("a single changed reading emitted %q, want it held for confirmation", event)
	}
	event, data := state.transition(beacon, beaconObservation{fileSig: "2:200"})
	if event != "file_changed" {
		t.Errorf("a confirmed change emitted %q, want file_changed", event)
	}
	if data["path"] != "/etc/x" {
		t.Errorf("data path = %v, want /etc/x", data["path"])
	}
	if event, _ := state.transition(beacon, beaconObservation{fileSig: "2:200"}); event != "" {
		t.Errorf("the settled signature emitted %q, want no event", event)
	}
}

// A file that changes and changes back inside the confirmation window emits
// nothing: the second reading disagrees with the first candidate, so the count
// starts over, and the third agrees with what is already recorded.
func TestABeaconDoesNotFireOnAFlap(t *testing.T) {

	beacon := types.Beacon{Name: "f", Type: "file", Path: "/etc/x"}
	state := &beaconState{}

	state.transition(beacon, beaconObservation{fileSig: "1:100"})

	for poll := range 6 {
		signature := "1:100"
		if poll%2 == 0 {
			signature = "2:200"
		}
		if event, _ := state.transition(beacon, beaconObservation{fileSig: signature}); event != "" {
			t.Fatalf("poll %d emitted %q; a value alternating on every poll must not fire", poll, event)
		}
	}
}

// A service beacon walks up, down, still down and back up.
func TestBeaconServiceTransition(t *testing.T) {

	beacon := types.Beacon{Name: "s", Type: "service", Service: "traefik"}
	state := &beaconState{}

	if event, _ := state.transition(beacon, beaconObservation{serviceUp: true}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: false}); event != "" {
		t.Errorf("one down reading emitted %q, want it held for confirmation", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: false}); event != "service_down" {
		t.Errorf("a confirmed outage emitted %q, want service_down", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: false}); event != "" {
		t.Errorf("still-down emitted %q, want no event", event)
	}
	state.transition(beacon, beaconObservation{serviceUp: true})
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: true}); event != "service_up" {
		t.Errorf("a confirmed recovery emitted %q, want service_up", event)
	}
}

// A probe that could not answer is not an outage.
//
// serviceIsRunning returned a bare false for "the service is down" and for "the
// probe timed out", so a systemctl too slow to answer inside its deadline - on a
// host under load, which is exactly when that happens - emitted service_down and
// converged a host whose only problem was being busy.
func TestAnUnreadableProbeIsNotAnOutage(t *testing.T) {

	beacon := types.Beacon{Name: "s", Type: "service", Service: "traefik"}
	state := &beaconState{}

	state.transition(beacon, beaconObservation{serviceUp: true})

	for poll := range 4 {
		if event, _ := state.transition(beacon, beaconObservation{unreadable: true}); event != "" {
			t.Fatalf("poll %d emitted %q from a probe that returned no answer", poll, event)
		}
	}

	// And the service is still recorded as up, so a real outage after this is
	// still an edge.
	state.transition(beacon, beaconObservation{serviceUp: false})
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: false}); event != "service_down" {
		t.Errorf("a real outage after unreadable polls emitted %q, want service_down", event)
	}
}

// A disk beacon fires on crossing its threshold and not on staying above it.
func TestBeaconDiskTransition(t *testing.T) {

	beacon := types.Beacon{Name: "d", Type: "disk", MountPoint: "/", Threshold: 90}
	state := &beaconState{}

	if event, _ := state.transition(beacon, beaconObservation{diskUsed: 50}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
	state.transition(beacon, beaconObservation{diskUsed: 95})
	event, data := state.transition(beacon, beaconObservation{diskUsed: 95})
	if event != "disk_high" {
		t.Errorf("crossing threshold emitted %q, want disk_high", event)
	}
	if data["used_percent"] != 95 {
		t.Errorf("data used_percent = %v, want 95", data["used_percent"])
	}
	if event, _ := state.transition(beacon, beaconObservation{diskUsed: 96}); event != "" {
		t.Errorf("still-high emitted %q, want no event", event)
	}
}

// Usage hovering at the threshold must not re-fire on every crossing.
//
// disk_high fires on the rising edge and there is no disk_ok to re-arm against,
// but the falling edge still has to be recorded - so without a low-water mark a
// filesystem oscillating at 89/91 around a threshold of 90, which is ordinary
// with logrotate running, emitted disk_high on every crossing forever.
func TestADiskBeaconDoesNotRefireWhileHovering(t *testing.T) {

	beacon := types.Beacon{Name: "d", Type: "disk", MountPoint: "/", Threshold: 90}
	state := &beaconState{}

	state.transition(beacon, beaconObservation{diskUsed: 50})
	state.transition(beacon, beaconObservation{diskUsed: 91})
	if event, _ := state.transition(beacon, beaconObservation{diskUsed: 91}); event != "disk_high" {
		t.Fatal("the first crossing did not fire")
	}

	for poll := range 8 {
		used := 91
		if poll%2 == 0 {
			used = 89
		}
		if event, _ := state.transition(beacon, beaconObservation{diskUsed: used}); event != "" {
			t.Fatalf("poll %d at %d%% emitted %q; usage hovering at the threshold must not re-fire", poll, used, event)
		}
	}

	// Genuinely recovering, then filling again, does fire: the margin re-arms it.
	for range confirmationsRequired {
		state.transition(beacon, beaconObservation{diskUsed: 70})
	}
	state.transition(beacon, beaconObservation{diskUsed: 95})
	if event, _ := state.transition(beacon, beaconObservation{diskUsed: 95}); event != "disk_high" {
		t.Errorf("a filesystem that recovered and filled again emitted %q, want disk_high", event)
	}
}

// configure keeps the observed state of a beacon whose name survives, so a
// steady beacon does not re-baseline every converge.
// A re-dispatch of the same beacon must not drop its baseline, and a beacon
// absent from the new set is forgotten.
func TestBeaconConfigurePreservesState(t *testing.T) {

	manager := newBeaconManager(nil, "agent-1", staticToken(""))
	beacon := types.Beacon{Name: "s", Type: "service", Service: "traefik"}

	manager.configure([]types.Beacon{beacon})
	manager.state["s"].transition(beacon, beaconObservation{serviceUp: true})

	manager.configure([]types.Beacon{beacon})
	if !manager.state["s"].known {
		t.Error("configure dropped the baseline of a surviving beacon")
	}

	manager.configure([]types.Beacon{})
	if _, ok := manager.state["s"]; ok {
		t.Error("configure kept state for a removed beacon")
	}
}
