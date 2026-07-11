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
func Merge(states []types.DesiredState) types.DesiredState {

	merged := types.DesiredState{}

	merged.Files = mergeKind(states, func(s types.DesiredState) []types.File { return s.Files }, func(f types.File) string { return f.Path })
	merged.Packages = mergeKind(states, func(s types.DesiredState) []types.Package { return s.Packages }, func(p types.Package) string { return p.Name })
	merged.Services = mergeKind(states, func(s types.DesiredState) []types.Service { return s.Services }, func(v types.Service) string { return v.Name })
	merged.Commands = mergeKind(states, func(s types.DesiredState) []types.Command { return s.Commands }, func(c types.Command) string { return c.Name })
	merged.Users = mergeKind(states, func(s types.DesiredState) []types.UserAccount { return s.Users }, func(u types.UserAccount) string { return u.Name })
	merged.Groups = mergeKind(states, func(s types.DesiredState) []types.Group { return s.Groups }, func(g types.Group) string { return g.Name })
	merged.Crons = mergeKind(states, func(s types.DesiredState) []types.Cron { return s.Crons }, func(c types.Cron) string { return c.Name })
	merged.Gits = mergeKind(states, func(s types.DesiredState) []types.Git { return s.Gits }, func(g types.Git) string { return g.Name })
	merged.Archives = mergeKind(states, func(s types.DesiredState) []types.Archive { return s.Archives }, func(a types.Archive) string { return a.Name })
	merged.Sysctls = mergeKind(states, func(s types.DesiredState) []types.Sysctl { return s.Sysctls }, func(x types.Sysctl) string { return x.Name })
	merged.Mounts = mergeKind(states, func(s types.DesiredState) []types.Mount { return s.Mounts }, func(m types.Mount) string { return m.Name })
	merged.KernelModules = mergeKind(states, func(s types.DesiredState) []types.KernelModule { return s.KernelModules }, func(k types.KernelModule) string { return k.Name })
	merged.Lines = mergeKind(states, func(s types.DesiredState) []types.LineInFile { return s.Lines }, func(l types.LineInFile) string { return l.Name })
	merged.Blocks = mergeKind(states, func(s types.DesiredState) []types.BlockInFile { return s.Blocks }, func(b types.BlockInFile) string { return b.Name })
	merged.Beacons = mergeKind(states, func(s types.DesiredState) []types.Beacon { return s.Beacons }, func(b types.Beacon) string { return b.Name })

	return merged
}

// mergeKind flattens one resource kind across states, keeping the last value for
// each key and preserving first-seen order.
func mergeKind[T any](states []types.DesiredState, get func(types.DesiredState) []T, key func(T) string) []T {

	byKey := map[string]T{}
	order := []string{}

	for _, state := range states {
		for _, item := range get(state) {
			k := key(item)
			if _, seen := byKey[k]; !seen {
				order = append(order, k)
			}
			byKey[k] = item
		}
	}

	if len(order) == 0 {
		return nil
	}

	merged := make([]T, 0, len(order))
	for _, k := range order {
		merged = append(merged, byKey[k])
	}
	return merged
}
