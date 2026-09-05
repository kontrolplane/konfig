package targeting

import (
	"reflect"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func orphanKinds(orphans []types.OrphanedResource) map[string]string {
	out := map[string]string{}
	for _, orphan := range orphans {
		out[orphan.Id] = orphan.Kind
	}
	return out
}

func TestOrphanedNamesWhatTheConfigurationDropped(t *testing.T) {

	old := types.DesiredState{
		Files:    []types.File{{Name: "motd", Path: "/etc/motd"}, {Name: "issue", Path: "/etc/issue"}},
		Packages: []types.Package{{Name: "nginx"}},
	}
	current := types.DesiredState{
		Files: []types.File{{Name: "motd", Path: "/etc/motd"}},
	}

	got := orphanKinds(Orphaned(old, current))

	if len(got) != 2 {
		t.Fatalf("expected 2 orphans, got %d: %v", len(got), got)
	}
	if got["file.issue"] != "file" {
		t.Errorf("expected file.issue orphaned as kind file, got %q", got["file.issue"])
	}
	if got["package.nginx"] != "package" {
		t.Errorf("expected package.nginx orphaned as kind package, got %q", got["package.nginx"])
	}
}

// A resource that is still declared is not an orphan however much it changed:
// the ledger is about existence, not content. Reading a modification as a
// removal would put a live resource on a list an operator reads as "delete
// these".
func TestOrphanedIgnoresAChangedResource(t *testing.T) {

	old := types.DesiredState{Files: []types.File{{Name: "motd", Path: "/etc/motd", Content: "before"}}}
	current := types.DesiredState{Files: []types.File{{Name: "motd", Path: "/etc/motd", Content: "after"}}}

	if orphans := Orphaned(old, current); len(orphans) != 0 {
		t.Fatalf("expected no orphans, got %v", orphanKinds(orphans))
	}
}

// The empty-configuration case, which is also the dangerous one: an org whose
// profiles all stopped matching, or a sync that landed an empty tree, orphans
// everything. Report-only is what makes that survivable, and the test records
// that the arithmetic does not special-case it - a caller that later learns to
// delete must decide what to do here on purpose.
func TestOrphanedReportsEverythingWhenNothingIsDeclared(t *testing.T) {

	old := types.DesiredState{
		Files:    []types.File{{Name: "motd", Path: "/etc/motd"}},
		Services: []types.Service{{Name: "nginx"}},
	}

	if orphans := Orphaned(old, types.DesiredState{}); len(orphans) != 2 {
		t.Fatalf("expected 2 orphans, got %v", orphanKinds(orphans))
	}
}

func TestOrphanedIsEmptyWithNoBaseline(t *testing.T) {

	current := types.DesiredState{Files: []types.File{{Name: "motd", Path: "/etc/motd"}}}

	if orphans := Orphaned(types.DesiredState{}, current); len(orphans) != 0 {
		t.Fatalf("expected no orphans without a baseline, got %v", orphanKinds(orphans))
	}
}

// Every registered kind must be able to appear on the ledger. The projection is
// a loop over the registry precisely so a new kind cannot be forgotten, and this
// is the test that fails if somebody replaces it with a switch: a state holding
// one resource of every kind must orphan every one of them, by name.
//
// One zero-valued resource in every registered slice, through reflection
// for the same reason the registry test does it: a per-kind fixture is a
// list that falls behind, and this cannot.
func TestOrphanedCoversEveryRegisteredKind(t *testing.T) {

	all := types.DesiredState{}
	value := reflect.ValueOf(&all).Elem()
	for i := 0; i < value.NumField(); i++ {
		field := value.Type().Field(i)
		if field.Name == "Beacons" || field.Type.Kind() != reflect.Slice {
			continue
		}
		value.Field(i).Set(reflect.MakeSlice(field.Type, 1, 1))
	}

	orphans := Orphaned(all, types.DesiredState{})

	if len(orphans) != len(types.Kinds) {
		t.Fatalf("a state with one resource of every kind orphaned %d of %d kinds", len(orphans), len(types.Kinds))
	}

	reported := map[string]bool{}
	for _, orphan := range orphans {
		reported[orphan.Kind] = true
	}
	for _, kind := range types.Kinds {
		if !reported[kind.Name] {
			t.Errorf("kind %q cannot appear on the orphan ledger", kind.Name)
		}
	}
}
