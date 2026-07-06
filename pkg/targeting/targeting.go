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

// Merge combines the desired states in order, de-duplicated by resource key
// (file path, package name, service name). Callers pass states lowest-priority
// first, so a later state wins a conflict.
func Merge(states []types.DesiredState) types.DesiredState {

	files := map[string]types.File{}
	packages := map[string]types.Package{}
	services := map[string]types.Service{}

	fileOrder := []string{}
	packageOrder := []string{}
	serviceOrder := []string{}

	for _, state := range states {
		for _, file := range state.Files {
			if _, seen := files[file.Path]; !seen {
				fileOrder = append(fileOrder, file.Path)
			}
			files[file.Path] = file
		}

		for _, pkg := range state.Packages {
			if _, seen := packages[pkg.Name]; !seen {
				packageOrder = append(packageOrder, pkg.Name)
			}
			packages[pkg.Name] = pkg
		}

		for _, service := range state.Services {
			if _, seen := services[service.Name]; !seen {
				serviceOrder = append(serviceOrder, service.Name)
			}
			services[service.Name] = service
		}
	}

	merged := types.DesiredState{}

	for _, key := range fileOrder {
		merged.Files = append(merged.Files, files[key])
	}
	for _, key := range packageOrder {
		merged.Packages = append(merged.Packages, packages[key])
	}
	for _, key := range serviceOrder {
		merged.Services = append(merged.Services, services[key])
	}

	return merged
}
