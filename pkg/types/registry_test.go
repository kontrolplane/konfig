package types

import (
	"reflect"
	"strings"
	"testing"
)

// The registry is only worth having if it cannot fall behind the struct it
// describes. A kind added to DesiredState and not registered would be invisible
// to the merge, the partial diff, the plan and the id list at once - which is
// exactly the class of silent under-reporting the registry exists to end, so it
// must fail here rather than in production.
//
// Beacons are deliberately outside the registry: they carry no id, take no part
// in the requisite graph, and the agent replaces them wholesale. The registry is
// keyed by block type rather than by Go field name, so the link back to a field
// is the id a resource of that kind reports.
func TestEveryResourceKindIsRegistered(t *testing.T) {

	registered := map[string]bool{}
	for _, kind := range Kinds {
		registered[kind.Name] = true
	}

	state := reflect.TypeOf(DesiredState{})
	for i := 0; i < state.NumField(); i++ {
		field := state.Field(i)

		if field.Name == "Beacons" {
			continue
		}
		if field.Type.Kind() != reflect.Slice {
			t.Fatalf("DesiredState.%s is not a slice; the registry assumes every kind is one", field.Name)
		}

		element := reflect.New(field.Type.Elem()).Interface()
		resource, ok := element.(Resource)
		if !ok {
			t.Fatalf("DesiredState.%s holds %s, which is not a Resource: embed Requisites and declare Id()",
				field.Name, field.Type.Elem().Name())
		}

		kind, _, found := strings.Cut(resource.Id(), ".")
		if !found {
			t.Fatalf("%s.Id() returned %q, which carries no <kind>.<name> prefix", field.Type.Elem().Name(), resource.Id())
		}
		if !registered[kind] {
			t.Errorf("DesiredState.%s declares kind %q, which is not registered in pkg/types/registry.go:\n"+
				"  a kind missing from the registry is dropped by Merge when two profiles match, is never seen as\n"+
				"  changed by the partial converge diff, and does not appear in a plan - none of which fail anything",
				field.Name, kind)
		}
	}
}

// The inverse: a registration whose slice is not on the state would panic on
// first use rather than be caught here.
func TestEveryRegisteredKindProjectsItsOwnSlice(t *testing.T) {

	for _, kind := range Kinds {
		state := DesiredState{}
		if got := kind.Len(&state); got != 0 {
			t.Errorf("%s: an empty state reports %d resources", kind.Name, got)
		}
		if got := kind.List(&state); len(got) != 0 {
			t.Errorf("%s: an empty state lists %d resources", kind.Name, got)
		}
	}
}

// Merge dedupes on a key that is deliberately not always the name: a file is
// keyed by its path, so two profiles writing the same destination collide the
// way an operator expects rather than producing two resources that fight on
// every converge. Pinned because the key is a per-kind argument and a
// copy-pasted registration would silently take the name.
func TestAFileMergesByPathAndNotByName(t *testing.T) {

	base := DesiredState{Files: []File{{Name: "motd_base", Path: "/etc/motd", Content: "base"}}}
	over := DesiredState{Files: []File{{Name: "motd_override", Path: "/etc/motd", Content: "override"}}}

	merged := DesiredState{}
	for _, kind := range Kinds {
		kind.Merge([]DesiredState{base, over}, &merged)
	}

	if len(merged.Files) != 1 {
		t.Fatalf("two files at one path merged to %d resources, want 1", len(merged.Files))
	}
	if merged.Files[0].Content != "override" {
		t.Errorf("the later state lost the merge: content is %q", merged.Files[0].Content)
	}
}

// The id order a state reports is what the console attributes resources to
// layers in, so it is the registry's order and not a map's.
func TestResourceIdsFollowRegistryOrder(t *testing.T) {

	state := DesiredState{
		Files:    []File{{Name: "a", Path: "/a"}},
		Packages: []Package{{Name: "b"}},
		Services: []Service{{Name: "c"}},
	}

	ids := state.ResourceIds()
	want := []string{"file.a", "package.b", "service.c"}
	if len(ids) != len(want) {
		t.Fatalf("got %v, want %v", ids, want)
	}
	for i := range want {
		if ids[i] != want[i] {
			t.Fatalf("got %v, want %v", ids, want)
		}
	}
}

// A state holding only beacons is not empty: the agent still has to be sent it,
// and treating it as empty would leave a host watching nothing.
func TestAStateOfOnlyBeaconsIsNotEmpty(t *testing.T) {

	if (DesiredState{}).IsEmpty() != true {
		t.Error("an empty state reports as non-empty")
	}
	if (DesiredState{Beacons: []Beacon{{Name: "w", Type: "file", Path: "/etc/hosts"}}}).IsEmpty() {
		t.Error("a state carrying a beacon reports as empty")
	}
}
