package targeting

import (
	"reflect"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// targeting_test.go covers the operators working. This file covers them
// refusing, which is the half that decides blast radius.
//
// A selector is the only thing standing between a document and the fleet. Every
// way it can be wrong divides into two outcomes, and they are not symmetric: a
// selector that matches too little leaves hosts unconverged, which somebody
// notices, and a selector that matches too much converges hosts that were never
// meant to be in scope, which nobody notices until it has happened everywhere.
// So the contract each operator has to keep is that an input it does not
// understand - a fact that is not there, a pattern that does not compile, an
// operator this build has never heard of - fails closed.
//
// The exception is not_equals, which holds for an absent fact on purpose, and is
// pinned here for that reason: it is the one requirement that can widen a
// selector rather than narrow it, and reading `os != windows` as "and every host
// that reports no os at all" is a thing an operator has to be able to look up.

func TestRequirementsFailClosed(t *testing.T) {

	facts := map[string]string{
		"os":      "linux",
		"role":    "web-1",
		"env":     "prod",
		"tainted": "",
	}

	cases := []struct {
		name        string
		requirement types.Requirement
		want        bool
	}{
		{
			// a build that has never heard of this operator must not treat it as
			// satisfied. it is what a newer console, or a hand-written API call,
			// can send.
			"an unknown operator matches nothing",
			types.Requirement{Fact: "os", Operator: "starts_with", Value: "lin"}, false,
		},
		{
			// the zero value of a Requirement. a requirement block that lost its
			// operator in a partial edit must not become "match everything".
			"an empty operator matches nothing",
			types.Requirement{Fact: "os", Value: "linux"}, false,
		},
		{
			// path.Match refuses an unterminated character class. the error is
			// discarded, and the important thing is which way it is discarded:
			// treating a pattern that does not compile as a match would fan a
			// typo out to the whole fleet.
			"a malformed glob matches nothing",
			types.Requirement{Fact: "role", Operator: types.OperatorMatches, Value: "web-["}, false,
		},
		{
			// `in` with no values is an empty set, and nothing is a member of it.
			"in with no values matches nothing",
			types.Requirement{Fact: "env", Operator: types.OperatorIn}, false,
		},
		{
			"in against an absent fact matches nothing",
			types.Requirement{Fact: "datacenter", Operator: types.OperatorIn, Values: []string{"ams", "fra"}}, false,
		},
		{
			"matches against an absent fact matches nothing",
			types.Requirement{Fact: "datacenter", Operator: types.OperatorMatches, Value: "*"}, false,
		},
		{
			// facts are compared byte for byte. an agent reporting "Linux" is a
			// different fleet from one reporting "linux", and quietly folding case
			// would make a selector match hosts its author did not name.
			"comparison is case sensitive",
			types.Requirement{Fact: "os", Operator: types.OperatorEquals, Value: "Linux"}, false,
		},
		{
			"a glob is case sensitive too",
			types.Requirement{Fact: "role", Operator: types.OperatorMatches, Value: "WEB-*"}, false,
		},
		{
			// path.Match is a *path* matcher: `*` does not cross a separator. any
			// fact carrying one - a mount point, a container path - globs by
			// segment rather than freely, which is surprising enough to pin.
			"a glob star does not cross a slash",
			types.Requirement{Fact: "mount", Operator: types.OperatorMatches, Value: "/var*"}, false,
		},
		{
			"a glob star does cross within a segment",
			types.Requirement{Fact: "role", Operator: types.OperatorMatches, Value: "web-*"}, true,
		},
		{
			// a fact present with an empty value exists. "reported nothing" and
			// "did not report" are different states of a host, and only the second
			// should fail an exists.
			"exists holds for a fact whose value is empty",
			types.Requirement{Fact: "tainted", Operator: types.OperatorExists}, true,
		},
		{
			"equals can compare against the empty string",
			types.Requirement{Fact: "tainted", Operator: types.OperatorEquals, Value: ""}, true,
		},
		{
			// equals against an absent fact is false rather than "both empty", so
			// a missing fact never satisfies a requirement by accident.
			"equals to empty does not match an absent fact",
			types.Requirement{Fact: "datacenter", Operator: types.OperatorEquals, Value: ""}, false,
		},
		{
			// the deliberate asymmetry: this is how a selector says "everything
			// except", and it necessarily includes hosts that never reported the
			// fact at all.
			"not_equals holds for an absent fact",
			types.Requirement{Fact: "datacenter", Operator: types.OperatorNotEquals, Value: "ams"}, true,
		},
		{
			"not_equals against an empty value",
			types.Requirement{Fact: "tainted", Operator: types.OperatorNotEquals, Value: ""}, false,
		},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {

			facts := facts
			if testCase.requirement.Fact == "mount" {
				facts = map[string]string{"mount": "/var/lib/docker"}
			}

			got := Matches(facts, types.Selector{Requirements: []types.Requirement{testCase.requirement}})
			if got != testCase.want {
				t.Errorf("Matches = %v, want %v", got, testCase.want)
			}
		})
	}
}

// The whole selector is an AND, and the failure has to survive the position it
// occupies: an implementation that returned on the first *satisfied* requirement
// rather than the first failed one would pass every single-requirement case
// above and match the entire fleet in production.
func TestOneFailedRequirementSinksTheSelector(t *testing.T) {

	facts := map[string]string{"os": "linux", "role": "web", "env": "prod"}

	holds := types.Requirement{Fact: "os", Operator: types.OperatorEquals, Value: "linux"}
	fails := types.Requirement{Fact: "env", Operator: types.OperatorEquals, Value: "staging"}
	alsoHolds := types.Requirement{Fact: "role", Operator: types.OperatorExists}

	positions := map[string][]types.Requirement{
		"first":  {fails, holds, alsoHolds},
		"middle": {holds, fails, alsoHolds},
		"last":   {holds, alsoHolds, fails},
	}

	for position, requirements := range positions {
		t.Run(position, func(t *testing.T) {
			if Matches(facts, types.Selector{Requirements: requirements}) {
				t.Errorf("a requirement that fails in %s position did not sink the selector", position)
			}
		})
	}

	if !Matches(facts, types.Selector{Requirements: []types.Requirement{holds, alsoHolds}}) {
		t.Error("a selector whose every requirement holds did not match")
	}
}

// An agent with no facts at all is a real state: a host that has registered and
// not yet reported, or one whose fact collection failed. It must match a selector
// that asks for nothing and nothing else - except a not_equals, which is the
// operator that holds on absence by design.
func TestAnAgentWithNoFacts(t *testing.T) {

	for _, facts := range []map[string]string{nil, {}} {

		if !Matches(facts, types.Selector{}) {
			t.Error("an empty selector did not match a factless agent")
		}
		if !Matches(facts, types.Selector{Requirements: []types.Requirement{}}) {
			t.Error("a selector with an empty requirement list did not match a factless agent")
		}

		narrowing := []types.Requirement{
			{Fact: "os", Operator: types.OperatorEquals, Value: "linux"},
			{Fact: "os", Operator: types.OperatorExists},
			{Fact: "os", Operator: types.OperatorMatches, Value: "*"},
			{Fact: "os", Operator: types.OperatorIn, Values: []string{"linux"}},
		}
		for _, requirement := range narrowing {
			if Matches(facts, types.Selector{Requirements: []types.Requirement{requirement}}) {
				t.Errorf("%s matched an agent with no facts", requirement.Operator)
			}
		}

		if !Matches(facts, types.Selector{Requirements: []types.Requirement{
			{Fact: "os", Operator: types.OperatorNotEquals, Value: "windows"},
		}}) {
			t.Error("not_equals did not hold for an agent with no facts")
		}
	}
}

// Merge is handed the layers lowest priority first, so what it does with nothing
// and with one layer is as much a part of the contract as what it does with a
// conflict - a converge with no matching profile has to produce an empty state
// rather than a nil-shaped surprise, and it is the path taken most often.
func TestMergeEdges(t *testing.T) {

	t.Run("no states is an empty state", func(t *testing.T) {
		if !Merge(nil).IsEmpty() {
			t.Error("merging nothing produced a non-empty state")
		}
		if !Merge([]types.DesiredState{}).IsEmpty() {
			t.Error("merging an empty slice produced a non-empty state")
		}
	})

	t.Run("merging empty states is empty", func(t *testing.T) {
		merged := Merge([]types.DesiredState{{}, {}, {}})
		if !merged.IsEmpty() {
			t.Errorf("merging empty states produced %v", merged.ResourceIds())
		}
		if merged.Beacons != nil {
			t.Errorf("beacons = %v, want nil when no state carries any", merged.Beacons)
		}
	})

	t.Run("a single state comes through unchanged", func(t *testing.T) {
		only := types.DesiredState{
			Files:    []types.File{{Name: "motd", Path: "/etc/motd", Content: "hi"}},
			Packages: []types.Package{{Name: "curl", Ensure: "present"}},
		}
		merged := Merge([]types.DesiredState{only})
		if !reflect.DeepEqual(merged.Files, only.Files) || !reflect.DeepEqual(merged.Packages, only.Packages) {
			t.Errorf("a lone state did not survive the merge: %+v", merged)
		}
	})
}

// Merge must not write back into the layers it was given. The profiles it merges
// are read from cache and merged again for the next agent, so a merge that
// mutated its input would leave every subsequent agent converging a state
// assembled for a different one - and the resources are structs in slices, which
// is exactly the shape that gets shared by accident.
func TestMergeDoesNotMutateItsInputs(t *testing.T) {

	base := types.DesiredState{
		Files:   []types.File{{Name: "motd", Path: "/etc/motd", Content: "base"}},
		Beacons: []types.Beacon{{Name: "disk", Type: "disk", MountPoint: "/", Threshold: 80}},
	}
	over := types.DesiredState{
		Files:   []types.File{{Name: "motd", Path: "/etc/motd", Content: "override"}},
		Beacons: []types.Beacon{{Name: "disk", Type: "disk", MountPoint: "/", Threshold: 95}},
	}

	Merge([]types.DesiredState{base, over})

	if base.Files[0].Content != "base" {
		t.Errorf("the lower layer's file was rewritten to %q", base.Files[0].Content)
	}
	if base.Beacons[0].Threshold != 80 {
		t.Errorf("the lower layer's beacon was rewritten to %d", base.Beacons[0].Threshold)
	}
	if len(base.Files) != 1 || len(over.Files) != 1 {
		t.Error("a layer's resource list changed length")
	}
}

// The merged order is first-seen, not last-won: a resource keeps the position
// the lowest layer that declared it gave it, while its value comes from the
// highest. The console attributes resources to layers by walking this order, so
// a resource that jumped to the end of the list when a higher-priority profile
// overrode it would be attributed to the wrong one.
func TestMergeKeepsFirstSeenOrder(t *testing.T) {

	base := types.DesiredState{Packages: []types.Package{
		{Name: "curl", Ensure: "present"},
		{Name: "vim", Ensure: "present"},
		{Name: "htop", Ensure: "present"},
	}}
	over := types.DesiredState{Packages: []types.Package{
		{Name: "vim", Ensure: "absent"},
		{Name: "jq", Ensure: "present"},
	}}

	merged := Merge([]types.DesiredState{base, over})

	want := []string{"curl", "vim", "htop", "jq"}
	got := []string{}
	for _, pkg := range merged.Packages {
		got = append(got, pkg.Name)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("merged order = %v, want %v (first-seen position, last-seen value)", got, want)
	}

	for _, pkg := range merged.Packages {
		if pkg.Name == "vim" && pkg.Ensure != "absent" {
			t.Errorf("vim kept the lower layer's value %q", pkg.Ensure)
		}
	}
}

// Beacons merge by the same rule as resources even though they are not
// registered as one, and the override case is what makes that worth stating: two
// layers watching the same name are one watcher with the higher layer's
// threshold, not two watchers racing to report the same disk.
func TestMergeBeaconsDedupeByName(t *testing.T) {

	low := types.DesiredState{Beacons: []types.Beacon{
		{Name: "disk", Type: "disk", MountPoint: "/", Threshold: 80},
		{Name: "nginx", Type: "service", Service: "nginx"},
	}}
	high := types.DesiredState{Beacons: []types.Beacon{
		{Name: "disk", Type: "disk", MountPoint: "/", Threshold: 95},
	}}

	merged := Merge([]types.DesiredState{low, high})

	if len(merged.Beacons) != 2 {
		t.Fatalf("got %d beacons, want 2 (disk deduped, nginx carried)", len(merged.Beacons))
	}
	if merged.Beacons[0].Name != "disk" || merged.Beacons[0].Threshold != 95 {
		t.Errorf("the disk beacon is %+v, want the higher layer's threshold in the first-seen slot",
			merged.Beacons[0])
	}
	if merged.Beacons[1].Name != "nginx" {
		t.Errorf("beacon order = %+v, want first-seen", merged.Beacons)
	}
}

// Every registered kind has to survive a merge, not just the handful a
// hand-written test happens to name. The registry exists because a forgotten
// kind vanished silently when two profiles matched, so the check walks it: a
// kind added tomorrow is covered by this the day it is registered.
func TestEveryKindSurvivesAMerge(t *testing.T) {

	populated := types.DesiredState{
		Files:         []types.File{{Name: "a", Path: "/a"}},
		Packages:      []types.Package{{Name: "a"}},
		Services:      []types.Service{{Name: "a"}},
		Commands:      []types.Command{{Name: "a", Run: "true"}},
		Users:         []types.UserAccount{{Name: "a"}},
		Groups:        []types.Group{{Name: "a"}},
		Crons:         []types.Cron{{Name: "a"}},
		Gits:          []types.Git{{Name: "a"}},
		Archives:      []types.Archive{{Name: "a"}},
		Sysctls:       []types.Sysctl{{Name: "a"}},
		Mounts:        []types.Mount{{Name: "a"}},
		KernelModules: []types.KernelModule{{Name: "a"}},
		Lines:         []types.LineInFile{{Name: "a"}},
		Blocks:        []types.BlockInFile{{Name: "a"}},
		PkgRepos:      []types.PkgRepo{{Name: "a"}},
		SystemdUnits:  []types.SystemdUnit{{Name: "a"}},
	}

	for _, kind := range types.Kinds {
		if kind.Len(&populated) == 0 {
			t.Fatalf("kind %q has no resource in this fixture; add one so the merge is actually "+
				"exercised for it", kind.Name)
		}
	}

	merged := Merge([]types.DesiredState{populated, {}})

	for _, kind := range types.Kinds {
		if kind.Len(&merged) != 1 {
			t.Errorf("kind %q came out of the merge with %d resources, want 1: a kind that "+
				"vanishes here vanishes whenever two profiles match an agent, with nothing reporting it",
				kind.Name, kind.Len(&merged))
		}
	}
}
