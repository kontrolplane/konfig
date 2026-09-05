package targeting

import (
	"bytes"
	"encoding/json"

	"github.com/kontrolplane/konfig/pkg/types"
)

// PartialState returns the subset of newState a converge must re-dispatch after
// a config change: every resource whose serialized form is new or changed since
// oldState, plus every resource connected to a changed one through a requisite
// (require/watch/onchanges, in either direction). Sending a whole
// requisite-connected group keeps ordering and change propagation intact (a
// watch still restarts its service) while groups that did not change are
// omitted. Beacons are always carried in full: they are agent-side watchers the
// agent replaces wholesale from what it receives, not part of the requisite graph.
//
// Both states must already have their konfig:// sources resolved to source_hash,
// so a changed artifact (same File, new content) is seen as a change.
func PartialState(oldState, newState types.DesiredState) types.DesiredState {

	old := collectResources(oldState)
	current := collectResources(newState)

	changed := map[string]bool{}
	for id, info := range current {
		if !bytes.Equal(old[id].content, info.content) {
			changed[id] = true
		}
	}

	if len(changed) == 0 {
		return types.DesiredState{Beacons: newState.Beacons}
	}

	keep := connectedResources(changed, current)

	partial := filterResources(newState, keep)
	partial.Beacons = newState.Beacons
	return partial
}

// connectedResources grows the changed set to the full requisite-connected
// component(s) it belongs to, so every included resource's ordering and triggers
// still resolve within the partial state.
//
// Undirected adjacency over the requisite graph: an edge between a resource
// and each id it requires/watches/onchanges (and back).
func connectedResources(changed map[string]bool, resources map[string]resourceInfo) map[string]bool {

	adjacency := map[string][]string{}
	for id, info := range resources {
		deps := append(append(append([]string{}, info.requisites.Require...), info.requisites.Watch...), info.requisites.OnChanges...)
		for _, dep := range deps {
			adjacency[id] = append(adjacency[id], dep)
			adjacency[dep] = append(adjacency[dep], id)
		}
	}

	keep := map[string]bool{}
	queue := []string{}
	for id := range changed {
		keep[id] = true
		queue = append(queue, id)
	}
	for len(queue) > 0 {
		id := queue[0]
		queue = queue[1:]
		for _, neighbour := range adjacency[id] {
			if !keep[neighbour] {
				keep[neighbour] = true
				queue = append(queue, neighbour)
			}
		}
	}
	return keep
}

// resourceInfo is a kind-agnostic view of one resource for diffing and requisite
// traversal: its canonical JSON (for change detection) and its requisites.
type resourceInfo struct {
	content    []byte
	requisites types.Requisites
}

// collectResources maps every resource in the state (by its id) to its info.
// Beacons are excluded; they carry no id and are handled separately.
//
// A kind missing from this projection was never seen as changed, so a config
// change to it was never re-dispatched - the quietest way a partial converge can
// be wrong. Walking the registry is what makes that unforgettable.
func collectResources(state types.DesiredState) map[string]resourceInfo {

	info := map[string]resourceInfo{}

	for _, resource := range state.Resources() {
		blob, _ := json.Marshal(resource)
		info[resource.Id()] = resourceInfo{content: blob, requisites: resource.Reqs()}
	}

	return info
}

// filterResources returns state with only the resources whose id is in keep.
// Beacons are carried through untouched by the caller.
func filterResources(state types.DesiredState, keep map[string]bool) types.DesiredState {

	out := types.DesiredState{}

	for _, kind := range types.Kinds {
		kind.Filter(&state, &out, func(id string) bool { return keep[id] })
	}

	return out
}
