package targeting

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestMatches(t *testing.T) {

	facts := map[string]string{"os": "linux", "role": "web-1", "env": "prod"}

	cases := []struct {
		name        string
		requirement types.Requirement
		want        bool
	}{
		{"equals hit", types.Requirement{Fact: "os", Operator: types.OperatorEquals, Value: "linux"}, true},
		{"equals miss", types.Requirement{Fact: "os", Operator: types.OperatorEquals, Value: "darwin"}, false},
		{"equals absent fact", types.Requirement{Fact: "missing", Operator: types.OperatorEquals, Value: "x"}, false},
		{"not_equals hit", types.Requirement{Fact: "os", Operator: types.OperatorNotEquals, Value: "darwin"}, true},
		{"not_equals absent fact is true", types.Requirement{Fact: "missing", Operator: types.OperatorNotEquals, Value: "x"}, true},
		{"matches glob", types.Requirement{Fact: "role", Operator: types.OperatorMatches, Value: "web-*"}, true},
		{"matches glob miss", types.Requirement{Fact: "role", Operator: types.OperatorMatches, Value: "db-*"}, false},
		{"in hit", types.Requirement{Fact: "env", Operator: types.OperatorIn, Values: []string{"staging", "prod"}}, true},
		{"in miss", types.Requirement{Fact: "env", Operator: types.OperatorIn, Values: []string{"staging"}}, false},
		{"exists hit", types.Requirement{Fact: "env", Operator: types.OperatorExists}, true},
		{"exists miss", types.Requirement{Fact: "datacenter", Operator: types.OperatorExists}, false},
	}

	for _, testCase := range cases {
		selector := types.Selector{Requirements: []types.Requirement{testCase.requirement}}

		got := Matches(facts, selector)
		if got != testCase.want {
			t.Errorf("%s: Matches = %v, want %v", testCase.name, got, testCase.want)
		}
	}
}

func TestMatchesEmptySelectorMatchesAll(t *testing.T) {

	if !Matches(map[string]string{}, types.Selector{}) {
		t.Error("empty selector should match every agent")
	}
}

func TestMatchesRequiresAll(t *testing.T) {

	facts := map[string]string{"os": "linux", "role": "web"}
	selector := types.Selector{Requirements: []types.Requirement{
		{Fact: "os", Operator: types.OperatorEquals, Value: "linux"},
		{Fact: "role", Operator: types.OperatorEquals, Value: "db"},
	}}

	if Matches(facts, selector) {
		t.Error("selector should not match when one requirement fails")
	}
}

func TestMergeLaterWins(t *testing.T) {

	base := types.DesiredState{
		Files:    []types.File{{Name: "motd", Path: "/etc/motd", Content: "base"}},
		Packages: []types.Package{{Name: "curl", Ensure: "present"}},
	}
	override := types.DesiredState{
		Files: []types.File{{Name: "motd", Path: "/etc/motd", Content: "override"}},
	}

	merged := Merge([]types.DesiredState{base, override})

	if len(merged.Files) != 1 {
		t.Fatalf("got %d files, want 1 (deduped by path)", len(merged.Files))
	}
	if merged.Files[0].Content != "override" {
		t.Errorf("file content = %q, want override (later wins)", merged.Files[0].Content)
	}
	if len(merged.Packages) != 1 || merged.Packages[0].Name != "curl" {
		t.Errorf("packages = %+v, want the base curl carried through", merged.Packages)
	}
}

// Beacons must survive the merge, or they would be dropped on every re-converge
// and agent restart even though the manual apply stored them.
func TestMergeCarriesBeacons(t *testing.T) {

	profile := types.DesiredState{
		Beacons: []types.Beacon{{Name: "disk", Type: "disk", Mountpoint: "/", Threshold: 90}},
	}
	manual := types.DesiredState{
		Beacons: []types.Beacon{{Name: "traefik", Type: "service", Service: "traefik"}},
	}

	merged := Merge([]types.DesiredState{profile, manual})

	if len(merged.Beacons) != 2 {
		t.Fatalf("got %d beacons, want 2 (both layers carried through)", len(merged.Beacons))
	}
}
