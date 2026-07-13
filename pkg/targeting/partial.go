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
// requisite-connected group keeps ordering and change propagation intact — a
// watch still restarts its service — while groups that did not change are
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
func connectedResources(changed map[string]bool, resources map[string]resourceInfo) map[string]bool {

	// Undirected adjacency over the requisite graph: an edge between a resource
	// and each id it requires/watches/onchanges (and back).
	adjacency := map[string][]string{}
	for id, info := range resources {
		deps := append(append(append([]string{}, info.requisites.Require...), info.requisites.Watch...), info.requisites.Onchanges...)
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
// Beacons are excluded — they carry no id and are handled separately.
func collectResources(state types.DesiredState) map[string]resourceInfo {

	info := map[string]resourceInfo{}

	addKind(info, state.Files, func(f types.File) string { return f.Id() }, func(f types.File) types.Requisites { return f.Requisites })
	addKind(info, state.Packages, func(p types.Package) string { return p.Id() }, func(p types.Package) types.Requisites { return p.Requisites })
	addKind(info, state.Services, func(s types.Service) string { return s.Id() }, func(s types.Service) types.Requisites { return s.Requisites })
	addKind(info, state.Commands, func(c types.Command) string { return c.Id() }, func(c types.Command) types.Requisites { return c.Requisites })
	addKind(info, state.Users, func(u types.UserAccount) string { return u.Id() }, func(u types.UserAccount) types.Requisites { return u.Requisites })
	addKind(info, state.Groups, func(g types.Group) string { return g.Id() }, func(g types.Group) types.Requisites { return g.Requisites })
	addKind(info, state.Crons, func(c types.Cron) string { return c.Id() }, func(c types.Cron) types.Requisites { return c.Requisites })
	addKind(info, state.Gits, func(g types.Git) string { return g.Id() }, func(g types.Git) types.Requisites { return g.Requisites })
	addKind(info, state.Archives, func(a types.Archive) string { return a.Id() }, func(a types.Archive) types.Requisites { return a.Requisites })
	addKind(info, state.Sysctls, func(s types.Sysctl) string { return s.Id() }, func(s types.Sysctl) types.Requisites { return s.Requisites })
	addKind(info, state.Mounts, func(m types.Mount) string { return m.Id() }, func(m types.Mount) types.Requisites { return m.Requisites })
	addKind(info, state.KernelModules, func(k types.KernelModule) string { return k.Id() }, func(k types.KernelModule) types.Requisites { return k.Requisites })
	addKind(info, state.Lines, func(l types.LineInFile) string { return l.Id() }, func(l types.LineInFile) types.Requisites { return l.Requisites })
	addKind(info, state.Blocks, func(b types.BlockInFile) string { return b.Id() }, func(b types.BlockInFile) types.Requisites { return b.Requisites })

	return info
}

// addKind adds one resource kind to the info map, keyed by id, with each
// resource's canonical JSON and requisites.
func addKind[T any](info map[string]resourceInfo, items []T, id func(T) string, requisites func(T) types.Requisites) {
	for _, item := range items {
		blob, _ := json.Marshal(item)
		info[id(item)] = resourceInfo{content: blob, requisites: requisites(item)}
	}
}

// filterResources returns state with only the resources whose id is in keep.
// Beacons are carried through untouched.
func filterResources(state types.DesiredState, keep map[string]bool) types.DesiredState {

	out := types.DesiredState{}

	out.Files = filterKind(state.Files, func(f types.File) string { return f.Id() }, keep)
	out.Packages = filterKind(state.Packages, func(p types.Package) string { return p.Id() }, keep)
	out.Services = filterKind(state.Services, func(s types.Service) string { return s.Id() }, keep)
	out.Commands = filterKind(state.Commands, func(c types.Command) string { return c.Id() }, keep)
	out.Users = filterKind(state.Users, func(u types.UserAccount) string { return u.Id() }, keep)
	out.Groups = filterKind(state.Groups, func(g types.Group) string { return g.Id() }, keep)
	out.Crons = filterKind(state.Crons, func(c types.Cron) string { return c.Id() }, keep)
	out.Gits = filterKind(state.Gits, func(g types.Git) string { return g.Id() }, keep)
	out.Archives = filterKind(state.Archives, func(a types.Archive) string { return a.Id() }, keep)
	out.Sysctls = filterKind(state.Sysctls, func(s types.Sysctl) string { return s.Id() }, keep)
	out.Mounts = filterKind(state.Mounts, func(m types.Mount) string { return m.Id() }, keep)
	out.KernelModules = filterKind(state.KernelModules, func(k types.KernelModule) string { return k.Id() }, keep)
	out.Lines = filterKind(state.Lines, func(l types.LineInFile) string { return l.Id() }, keep)
	out.Blocks = filterKind(state.Blocks, func(b types.BlockInFile) string { return b.Id() }, keep)

	return out
}

// filterKind returns the items whose id is in keep, or nil when none are.
func filterKind[T any](items []T, id func(T) string, keep map[string]bool) []T {
	out := []T{}
	for _, item := range items {
		if keep[id(item)] {
			out = append(out, item)
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
