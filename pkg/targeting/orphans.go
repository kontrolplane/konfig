package targeting

import "github.com/kontrolplane/konfig/pkg/types"

// Orphaned returns the resources oldState declared and newState no longer does.
//
// This is the half of a declarative system konfig did not have: the repository
// says what should exist, and deleting a block said nothing at all - the
// resource simply stopped being dispatched and stayed on every host that had
// it, forever, with the only remedy a hand-written `ensure = "absent"`
// tombstone somebody has to remember to delete later. Argo and Flux answer this
// with prune against a recorded inventory; konfig already keeps that inventory
// (the partial-converge baseline in dispatched_state), so what was missing was
// reading it in the other direction.
//
// The result is a *ledger entry*, not a view: after the next dispatch the
// baseline no longer holds the resource either, so nothing can recompute this
// later. It has to be recorded when it happens or it is lost.
//
// Nothing here deletes anything. A resource kind has no universal inverse - a
// `file` has `ensure = "absent"` but a `command` cannot be un-run, stopping a
// `service` is a different intent from ceasing to manage it, and un-setting a
// `sysctl` has no defined value to return to - so what an orphan gets is a
// report naming it, and the decision stays with the operator.
//
// Walked through the registry rather than a switch over kinds, for the
// reason the registry exists: a kind this loop forgot would be a kind that
// can never be reported as orphaned, and nothing would fail.
func Orphaned(oldState, newState types.DesiredState) []types.OrphanedResource {

	current := map[string]bool{}
	for _, kind := range types.Kinds {
		for _, resource := range kind.List(&newState) {
			current[resource.Id()] = true
		}
	}

	orphans := []types.OrphanedResource{}
	for _, kind := range types.Kinds {
		for _, resource := range kind.List(&oldState) {
			if !current[resource.Id()] {
				orphans = append(orphans, types.OrphanedResource{Id: resource.Id(), Kind: kind.Name})
			}
		}
	}

	return orphans
}

// Redeclared returns the ids newState declares that oldState did not.
//
// It exists for the ledger's sake rather than the dispatch's: these are exactly
// the entries that must leave an agent's orphan list, because a resource the
// configuration declares again is not orphaned however long it was gone. Ids
// rather than resources, since removing a ledger row needs nothing else.
//
// Computing it here, from the same two states, is what keeps the ledger free on
// a converge that changed nothing: a drift converge dispatches the state it
// dispatched last time, so both this and Orphaned are empty and the ledger does
// no work at all.
func Redeclared(oldState, newState types.DesiredState) []string {

	before := map[string]bool{}
	for _, kind := range types.Kinds {
		for _, resource := range kind.List(&oldState) {
			before[resource.Id()] = true
		}
	}

	added := []string{}
	for _, kind := range types.Kinds {
		for _, resource := range kind.List(&newState) {
			if !before[resource.Id()] {
				added = append(added, resource.Id())
			}
		}
	}

	return added
}
