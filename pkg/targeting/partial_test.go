package targeting

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func ids(state types.DesiredState) map[string]bool {
	set := map[string]bool{}
	for _, id := range state.ResourceIDs() {
		set[id] = true
	}
	return set
}

// An unchanged state yields no resources (only beacons carry through), so a
// converge with no config change dispatches nothing to check.
func TestPartialStateNoChange(t *testing.T) {

	state := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
		Beacons:  []types.Beacon{{Name: "watch-nginx", Type: "service", Service: "nginx"}},
	}

	partial := PartialState(state, state)

	if len(partial.ResourceIDs()) != 0 {
		t.Errorf("expected no resources, got %v", partial.ResourceIDs())
	}
	if len(partial.Beacons) != 1 {
		t.Errorf("beacons must always be carried in full, got %d", len(partial.Beacons))
	}
}

// A changed resource pulls in its whole requisite-connected component (so a
// watch still restarts its service), while unrelated unchanged resources are
// omitted.
func TestPartialStateSendsChangedClosure(t *testing.T) {

	old := types.DesiredState{
		Files:    []types.File{{Name: "conf", Path: "/etc/nginx.conf", Content: "old"}},
		Services: []types.Service{{Name: "nginx", Ensure: "running", Requisites: types.Requisites{Watch: []string{"file.conf"}}}},
		Packages: []types.Package{{Name: "curl", Ensure: "present"}},
	}
	current := old
	current.Files = []types.File{{Name: "conf", Path: "/etc/nginx.conf", Content: "new"}} // only the file changed

	got := ids(PartialState(old, current))

	if !got["file.conf"] {
		t.Error("changed file.conf must be sent")
	}
	if !got["service.nginx"] {
		t.Error("service.nginx watches the changed file, so it must be sent (to restart)")
	}
	if got["package.curl"] {
		t.Error("unchanged, unconnected package.curl must be omitted")
	}
}

// A new resource is sent along with what it requires, so ordering resolves
// within the partial state.
func TestPartialStatePullsInRequisites(t *testing.T) {

	old := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
	}
	current := old
	current.Files = []types.File{{
		Name: "conf", Path: "/etc/nginx.conf", Content: "x",
		Requisites: types.Requisites{Require: []string{"package.nginx"}},
	}}

	got := ids(PartialState(old, current))

	if !got["file.conf"] {
		t.Error("new file.conf must be sent")
	}
	if !got["package.nginx"] {
		t.Error("file.conf requires package.nginx, so it must be pulled in for ordering")
	}
}
