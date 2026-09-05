package controlplane

import (
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/kontrolplane/konfig/internal/controlplane/render"
)

// stateProvenance must attribute each resource to the LAST layer that set it,
// matching the last-wins rule targeting.Merge applies, so the UI shows the same
// source that actually converges.
func TestStateProvenance(t *testing.T) {

	sources := []render.Source{
		{Origin: types.ResourceSource{Origin: "module", ProfileName: "web", ModuleName: "base"}, State: types.DesiredState{
			Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
		}},
		{Origin: types.ResourceSource{Origin: "profile", ProfileName: "web"}, State: types.DesiredState{
			Packages: []types.Package{{Name: "nginx", Ensure: "present"}}, // overrides the module
			Files:    []types.File{{Name: "conf", Path: "/etc/nginx.conf"}},
		}},
		{Origin: types.ResourceSource{Origin: "manual"}, State: types.DesiredState{
			Commands: []types.Command{{Name: "reload", Run: "nginx -s reload"}},
		}},
	}

	got := render.Provenance(sources)

	want := map[string]string{
		"package.nginx":  "profile", // last layer with nginx wins
		"file.conf":      "profile",
		"command.reload": "manual",
	}

	if len(got) != len(want) {
		t.Fatalf("provenance has %d entries, want %d: %v", len(got), len(want), got)
	}
	for id, origin := range want {
		if got[id].Origin != origin {
			t.Errorf("provenance[%q].Origin = %q, want %q", id, got[id].Origin, origin)
		}
	}
}

// mergeStates and stateProvenance derive from the same layers, so every merged
// resource must have an attribution and vice versa.
func TestMergeAndProvenanceAgree(t *testing.T) {

	sources := []render.Source{
		{Origin: types.ResourceSource{Origin: "profile", ProfileName: "web"}, State: types.DesiredState{
			Packages: []types.Package{{Name: "nginx"}},
			Services: []types.Service{{Name: "nginx"}},
		}},
		{Origin: types.ResourceSource{Origin: "manual"}, State: types.DesiredState{
			Files: []types.File{{Name: "motd", Path: "/etc/motd"}},
		}},
	}

	merged := render.Merge(sources)
	provenance := render.Provenance(sources)

	for _, id := range merged.ResourceIds() {
		if _, ok := provenance[id]; !ok {
			t.Errorf("merged resource %q has no source attribution", id)
		}
	}
	if len(provenance) != len(merged.ResourceIds()) {
		t.Errorf("provenance has %d entries but merged state has %d resources",
			len(provenance), len(merged.ResourceIds()))
	}
}

// getAgentState must serve the merged state AND a populated sources map through
// the real HTTP handler. In-memory/no-auth mode only has the manual layer, so
// every resource is attributed to "manual".
func TestGetAgentStateResponseIncludesSources(t *testing.T) {

	store := storage.NewFake()
	if err := store.CreateAgent(&types.Agent{Id: "agent-1"}); err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}
	if err := store.SetDesiredState("agent-1", types.DesiredState{
		Files: []types.File{{Name: "motd", Path: "/etc/motd", Content: "hi"}},
	}); err != nil {
		t.Fatalf("SetDesiredState: %v", err)
	}

	cp := NewControlplane(store, nil)

	req := httptest.NewRequest("GET", "/agents/agent-1/state", nil)
	req = mux.SetURLVars(req, map[string]string{"id": "agent-1"})
	rec := httptest.NewRecorder()

	cp.getAgentState(rec, req)

	if rec.Code != 200 {
		t.Fatalf("status = %d, want 200", rec.Code)
	}

	var body struct {
		types.DesiredState
		Sources map[string]types.ResourceSource `json:"sources"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v (body: %s)", err, rec.Body.String())
	}

	if len(body.Files) != 1 || body.Files[0].Name != "motd" {
		t.Fatalf("files = %+v, want the motd file", body.Files)
	}
	source, ok := body.Sources["file.motd"]
	if !ok {
		t.Fatalf("sources missing file.motd: %+v", body.Sources)
	}
	if source.Origin != "manual" {
		t.Errorf("file.motd origin = %q, want %q", source.Origin, "manual")
	}
}
