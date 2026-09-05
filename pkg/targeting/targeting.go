// Package targeting decides which agents a profile's selector matches and
// merges the desired states of the profiles that match.
package targeting

import (
	"path"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Matches reports whether an agent's facts satisfy every requirement in the
// selector (logical AND). A selector with no requirements matches every agent.
func Matches(facts map[string]string, selector types.Selector) bool {

	for _, requirement := range selector.Requirements {
		if !requirementHolds(facts, requirement) {
			return false
		}
	}

	return true
}

func requirementHolds(facts map[string]string, requirement types.Requirement) bool {

	value, present := facts[requirement.Fact]

	switch requirement.Operator {
	case types.OperatorExists:
		return present

	case types.OperatorEquals:
		return present && value == requirement.Value

	case types.OperatorNotEquals:
		return value != requirement.Value

	case types.OperatorMatches:
		if !present {
			return false
		}
		matched, err := path.Match(requirement.Value, value)
		return err == nil && matched

	case types.OperatorIn:
		if !present {
			return false
		}
		for _, candidate := range requirement.Values {
			if value == candidate {
				return true
			}
		}
		return false

	default:
		return false
	}
}

// Merge combines the desired states in order, de-duplicated by each resource's
// key (a file by its path, everything else by name). Callers pass states
// lowest-priority first, so a later state wins a conflict.
//
// Every registered kind merges by the same rule, so this is a loop rather than a
// line per kind: a kind that was forgotten here used to vanish silently whenever
// two profiles both matched an agent, which is a resource going missing with
// nothing reporting it.
//
// Beacons are not registered - they carry no id and take no part in the
// requisite graph - so they merge by name here.
func Merge(states []types.DesiredState) types.DesiredState {

	merged := types.DesiredState{}

	for _, kind := range types.Kinds {
		kind.Merge(states, &merged)
	}

	merged.Beacons = mergeBeacons(states)

	return merged
}

// mergeBeacons flattens beacons across states, keeping the last value for each
// name and preserving first-seen order: the same rule Kind.Merge applies, for the
// one thing in a state that is not a resource.
func mergeBeacons(states []types.DesiredState) []types.Beacon {

	byName := map[string]types.Beacon{}
	order := []string{}

	for _, state := range states {
		for _, beacon := range state.Beacons {
			if _, seen := byName[beacon.Name]; !seen {
				order = append(order, beacon.Name)
			}
			byName[beacon.Name] = beacon
		}
	}

	if len(order) == 0 {
		return nil
	}

	merged := make([]types.Beacon, 0, len(order))
	for _, name := range order {
		merged = append(merged, byName[name])
	}
	return merged
}
