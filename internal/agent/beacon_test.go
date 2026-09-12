package agent

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestBeaconFileTransition checks a file beacon is edge-triggered: the first
// observation only takes a baseline, an unchanged signature stays silent, and a
// changed one emits file_changed.
func TestBeaconFileTransition(t *testing.T) {

	beacon := types.Beacon{Name: "f", Type: "file", Path: "/etc/x"}
	state := &beaconState{}

	if event, _ := state.transition(beacon, beaconObservation{fileSig: "1:100"}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{fileSig: "1:100"}); event != "" {
		t.Errorf("unchanged file emitted %q, want no event", event)
	}
	event, data := state.transition(beacon, beaconObservation{fileSig: "2:200"})
	if event != "file_changed" {
		t.Errorf("changed file emitted %q, want file_changed", event)
	}
	if data["path"] != "/etc/x" {
		t.Errorf("data path = %v, want /etc/x", data["path"])
	}
}

// TestBeaconServiceTransition walks a service beacon through up, down, still
// down and back up. Only the transitions emit: the baseline and the repeated
// down are silent, because the beacon is edge-triggered.
func TestBeaconServiceTransition(t *testing.T) {

	beacon := types.Beacon{Name: "s", Type: "service", Service: "traefik"}
	state := &beaconState{}

	if event, _ := state.transition(beacon, beaconObservation{serviceUp: true}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: false}); event != "service_down" {
		t.Errorf("service going down emitted %q, want service_down", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: false}); event != "" {
		t.Errorf("still-down emitted %q, want no event", event)
	}
	if event, _ := state.transition(beacon, beaconObservation{serviceUp: true}); event != "service_up" {
		t.Errorf("service recovering emitted %q, want service_up", event)
	}
}

// TestBeaconDiskTransition checks a disk beacon fires on crossing its threshold
// and not on staying above it: baseline below is silent, the crossing emits
// disk_high, and a second reading still high emits nothing.
func TestBeaconDiskTransition(t *testing.T) {

	beacon := types.Beacon{Name: "d", Type: "disk", MountPoint: "/", Threshold: 90}
	state := &beaconState{}

	if event, _ := state.transition(beacon, beaconObservation{diskUsed: 50}); event != "" {
		t.Errorf("baseline emitted %q, want no event", event)
	}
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
