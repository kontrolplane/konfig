package agent

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestBeaconFileTransition(t *testing.T) {

	beacon := types.Beacon{Name: "f", Type: "file", Path: "/etc/x"}
	state := &beaconState{}

	// First observation takes a baseline; it must not emit.
	if event, _ := state.transition(beacon, beaconObservation{fileSig: "1:100"}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
	// Same signature: still nothing.
	if event, _ := state.transition(beacon, beaconObservation{fileSig: "1:100"}); event != "" {
		t.Errorf("unchanged file emitted %q, want no event", event)
	}
	// Changed signature: file_changed.
	event, data := state.transition(beacon, beaconObservation{fileSig: "2:200"})
	if event != "file_changed" {
		t.Errorf("changed file emitted %q, want file_changed", event)
	}
	if data["path"] != "/etc/x" {
		t.Errorf("data path = %v, want /etc/x", data["path"])
	}
}

func TestBeaconServiceTransition(t *testing.T) {

	beacon := types.Beacon{Name: "s", Type: "service", Service: "traefik"}
	state := &beaconState{}

	// Baseline: service up, no event.
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: true}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
	// Down: service_down.
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: false}); event != "service_down" {
		t.Errorf("service going down emitted %q, want service_down", event)
	}
	// Still down: edge-triggered, so nothing.
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: false}); event != "" {
		t.Errorf("still-down emitted %q, want no event", event)
	}
	// Back up: service_up.
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: true}); event != "service_up" {
		t.Errorf("service recovering emitted %q, want service_up", event)
	}
}

func TestBeaconDiskTransition(t *testing.T) {

	beacon := types.Beacon{Name: "d", Type: "disk", MountPoint: "/", Threshold: 90}
	state := &beaconState{}

	// Baseline below threshold: no event.
	if event, _ := state.transition(beacon, beaconObservation{diskUsed: 50}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
	// Crossing the threshold: disk_high.
	event, data := state.transition(beacon, beaconObservation{diskUsed: 95})
	if event != "disk_high" {
		t.Errorf("crossing threshold emitted %q, want disk_high", event)
	}
	if data["used_percent"] != 95 {
		t.Errorf("data used_percent = %v, want 95", data["used_percent"])
	}
	// Still high: edge-triggered, so nothing.
	if event, _ := state.transition(beacon, beaconObservation{diskUsed: 96}); event != "" {
		t.Errorf("still-high emitted %q, want no event", event)
	}
}

// configure keeps the observed state of a beacon whose name survives, so a
// steady beacon does not re-baseline every converge.
func TestBeaconConfigurePreservesState(t *testing.T) {

	manager := newBeaconManager(nil, "agent-1", "")
	beacon := types.Beacon{Name: "s", Type: "service", Service: "traefik"}

	manager.configure([]types.Beacon{beacon})
	manager.state["s"].transition(beacon, beaconObservation{serviceUp: true}) // baseline

	// Re-dispatch of the same beacon must not drop the baseline.
	manager.configure([]types.Beacon{beacon})
	if !manager.state["s"].known {
		t.Error("configure dropped the baseline of a surviving beacon")
	}

	// A beacon that is gone from the new set is forgotten.
	manager.configure([]types.Beacon{})
	if _, ok := manager.state["s"]; ok {
		t.Error("configure kept state for a removed beacon")
	}
}
