package controlplane

import (
	"testing"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/kontrolplane/konfig/internal/controlplane/render"
)

// Without auth mode the file store is unavailable, so sourced files are dropped
// while plain files pass through untouched.
func TestResolveFileSourcesNoAuth(t *testing.T) {

	cp := NewControlplane(storage.NewFake(), nil)

	state := types.DesiredState{Files: []types.File{
		{Name: "plain", Path: "/etc/plain", Content: "keep"},
		{Name: "sourced", Path: "/etc/motd", Source: "konfig://motd"},
		{Name: "bad-scheme", Path: "/etc/x", Source: "https://example.com/x"},
	}}

	cp.resolveFileSources(t.Context(), "agent-1", &state)

	if len(state.Files) != 1 || state.Files[0].Name != "plain" || state.Files[0].Content != "keep" {
		t.Fatalf("expected only the plain file to survive, got %+v", state.Files)
	}
}

// Without auth mode the file store is unavailable, so an artifact request over
// NATS is answered with an error rather than content.
func TestHandleArtifactRequestNoAuth(t *testing.T) {

	cp := NewControlplane(storage.NewFake(), nil)

	reply := cp.handleArtifactRequest(t.Context(), &types.ArtifactRequest{Hash: "abc", Token: "tok"})

	if reply.Error == "" {
		t.Fatal("expected an error reply when the file store is unavailable")
	}
	if reply.Content != nil {
		t.Fatalf("expected no content, got %q", reply.Content)
	}
}

// A render file is templated with the agent's variables; an unknown key fails
// closed rather than writing a blank.
func TestRenderFileTemplate(t *testing.T) {
	vars := map[string]any{
		"hostname": "web-01",
		"value":    map[string]string{"env": "prod"},
	}

	got, err := render.FileTemplate([]byte("host {{ .hostname }} env {{ .value.env }}"), vars)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if got != "host web-01 env prod" {
		t.Errorf("got %q", got)
	}

	if plain, err := render.FileTemplate([]byte("no placeholders here"), vars); err != nil || plain != "no placeholders here" {
		t.Errorf("plain content should pass through verbatim, got %q err %v", plain, err)
	}

	if _, err := render.FileTemplate([]byte("{{ .missing }}"), vars); err == nil {
		t.Error("an unknown key should fail closed, got no error")
	}
}
