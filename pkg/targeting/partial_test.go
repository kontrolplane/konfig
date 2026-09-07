package targeting

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func ids(state types.DesiredState) map[string]bool {
	set := map[string]bool{}
	for _, id := range state.ResourceIds() {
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

	if len(partial.ResourceIds()) != 0 {
		t.Errorf("expected no resources, got %v", partial.ResourceIds())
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
	current.Files = []types.File{{Name: "conf", Path: "/etc/nginx.conf", Content: "new"}}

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

// The connected component is the transitive one, not the immediate neighbours.
// A chain (package <- file <- service) has to travel the whole way: sending the
// changed file and the service that watches it, while leaving out the package
// the file requires, produces a partial state whose ordering cannot resolve -
// the file requires an id that is not in the batch.
func TestPartialStateFollowsTheChain(t *testing.T) {

	old := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
		Files: []types.File{{
			Name: "conf", Path: "/etc/nginx.conf", Content: "old",
			Requisites: types.Requisites{Require: []string{"package.nginx"}},
		}},
		Services: []types.Service{{
			Name: "nginx", Ensure: "running",
			Requisites: types.Requisites{Watch: []string{"file.conf"}},
		}},
		Commands: []types.Command{{Name: "unrelated", Run: "true"}},
	}
	current := old
	current.Files = []types.File{{
		Name: "conf", Path: "/etc/nginx.conf", Content: "new",
		Requisites: types.Requisites{Require: []string{"package.nginx"}},
	}}

	got := ids(PartialState(old, current))

	for _, id := range []string{"file.conf", "package.nginx", "service.nginx"} {
		if !got[id] {
			t.Errorf("%s is in the changed file's component and was not sent", id)
		}
	}
	if got["command.unrelated"] {
		t.Error("a resource in no component with the change was sent")
	}
}

// The graph is undirected, so the traversal has to work from either end. A
// changed *service* pulls in the file it watches even though the edge is
// declared on the service: the file is what the service's refresh is defined
// against, and a batch holding one without the other cannot evaluate it.
func TestPartialStateTraversesRequisitesBothWays(t *testing.T) {

	old := types.DesiredState{
		Files: []types.File{{Name: "conf", Path: "/etc/nginx.conf", Content: "same"}},
		Services: []types.Service{{
			Name: "nginx", Ensure: "running",
			Requisites: types.Requisites{Watch: []string{"file.conf"}},
		}},
	}
	current := old
	current.Services = []types.Service{{
		Name: "nginx", Ensure: "stopped",
		Requisites: types.Requisites{Watch: []string{"file.conf"}},
	}}

	got := ids(PartialState(old, current))

	if !got["service.nginx"] {
		t.Error("the changed service was not sent")
	}
	if !got["file.conf"] {
		t.Error("the file the changed service watches was not sent: the edge is declared on " +
			"the service, and the traversal has to read it from both ends")
	}
}

// Two components that share no requisite are dispatched independently. This is
// the whole value of a partial converge - a one-line change to one document does
// not re-check a thousand unrelated resources - so it is worth asserting rather
// than assuming.
func TestPartialStateKeepsComponentsApart(t *testing.T) {

	old := types.DesiredState{
		Files: []types.File{
			{Name: "web", Path: "/etc/web.conf", Content: "old"},
			{Name: "db", Path: "/etc/db.conf", Content: "same"},
		},
		Services: []types.Service{
			{Name: "web", Ensure: "running", Requisites: types.Requisites{Watch: []string{"file.web"}}},
			{Name: "db", Ensure: "running", Requisites: types.Requisites{Watch: []string{"file.db"}}},
		},
	}
	current := old
	current.Files = []types.File{
		{Name: "web", Path: "/etc/web.conf", Content: "new"},
		{Name: "db", Path: "/etc/db.conf", Content: "same"},
	}

	got := ids(PartialState(old, current))

	if !got["file.web"] || !got["service.web"] {
		t.Errorf("the changed component was not sent in full: %v", got)
	}
	if got["file.db"] || got["service.db"] {
		t.Errorf("an untouched component was dragged in: %v", got)
	}
}

// A requisite naming a resource that is not in the state must not derail the
// traversal. konfig validate rejects a dangling reference, but a partial state is
// assembled from stored documents that were validated by an older build, and a
// crash or an empty batch here would be a converge that stops rather than a
// reference that is merely unresolvable.
func TestPartialStateSurvivesADanglingRequisite(t *testing.T) {

	old := types.DesiredState{
		Files: []types.File{{
			Name: "conf", Path: "/etc/app.conf", Content: "old",
			Requisites: types.Requisites{Require: []string{"package.never-declared"}},
		}},
	}
	current := old
	current.Files = []types.File{{
		Name: "conf", Path: "/etc/app.conf", Content: "new",
		Requisites: types.Requisites{Require: []string{"package.never-declared"}},
	}}

	got := ids(PartialState(old, current))

	if !got["file.conf"] {
		t.Error("a resource with a dangling requisite was not sent")
	}
	if len(got) != 1 {
		t.Errorf("got %v, want only the changed resource: a reference to a resource that is not "+
			"in the state cannot contribute one to the batch", got)
	}
}

// A first dispatch - no baseline at all - sends everything, because everything is
// new. The empty-old-state path is the one taken on every freshly enrolled agent
// and after every state reset, so "no changes, send nothing" would leave a new
// host converging nothing at all.
func TestPartialStateFromNothingSendsEverything(t *testing.T) {

	current := types.DesiredState{
		Files:    []types.File{{Name: "motd", Path: "/etc/motd", Content: "hi"}},
		Packages: []types.Package{{Name: "curl", Ensure: "present"}},
		Services: []types.Service{{Name: "nginx", Ensure: "running"}},
	}

	got := ids(PartialState(types.DesiredState{}, current))

	if len(got) != 3 {
		t.Errorf("a first dispatch sent %v, want every resource", got)
	}
}

// A resource that only disappears from the state re-dispatches nothing, and that
// is the contract rather than an oversight: konfig stops managing what is no
// longer declared, it does not delete it, and removal is spelled `ensure =
// absent` - which is a change to a resource that is still there, and so is
// carried by the ordinary path above. Pinned because it looks like a gap, and a
// future reader deciding it is one should have to change this test on purpose.
func TestPartialStateIgnoresARemovedResource(t *testing.T) {

	old := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
		Files:    []types.File{{Name: "motd", Path: "/etc/motd", Content: "hi"}},
	}
	current := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
	}

	partial := PartialState(old, current)

	if len(partial.ResourceIds()) != 0 {
		t.Errorf("dropping a resource dispatched %v; removal is expressed as `ensure = absent`, "+
			"which is a change to a declared resource", partial.ResourceIds())
	}

	// and the same document written as a removal *is* dispatched.
	removed := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
		Files:    []types.File{{Name: "motd", Path: "/etc/motd", Ensure: "absent"}},
	}
	if !ids(PartialState(old, removed))["file.motd"] {
		t.Error("a file switched to `ensure = absent` was not dispatched")
	}
}

// Beacons are replaced wholesale from whatever the agent receives, so they ride
// on every partial state - including one carrying resources, which is the case a
// beacons-only early return would be tempted to skip.
func TestPartialStateAlwaysCarriesBeacons(t *testing.T) {

	old := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
		Beacons:  []types.Beacon{{Name: "old", Type: "service", Service: "nginx"}},
	}
	current := types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "absent"}},
		Beacons: []types.Beacon{
			{Name: "disk", Type: "disk", MountPoint: "/", Threshold: 90},
			{Name: "boot", Type: "file", Path: "/etc/hosts"},
		},
	}

	partial := PartialState(old, current)

	if len(partial.Beacons) != 2 || partial.Beacons[0].Name != "disk" {
		t.Errorf("beacons = %+v, want the new state's two, in order: the agent replaces its "+
			"watchers from what it receives, so a partial list silently stops watching things",
			partial.Beacons)
	}
	if !ids(partial)["package.nginx"] {
		t.Error("the changed package was not sent alongside the beacons")
	}
}
