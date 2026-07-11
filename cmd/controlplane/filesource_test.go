package main

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Without auth mode the file store is unavailable, so sourced files are dropped
// while plain files pass through untouched.
func TestResolveFileSourcesNoAuth(t *testing.T) {

	cp := NewControlplane(storage.NewMemory(), nil)

	state := types.DesiredState{Files: []types.File{
		{Name: "plain", Path: "/etc/plain", Content: "keep"},
		{Name: "sourced", Path: "/etc/motd", Source: "konfig://motd"},
		{Name: "bad-scheme", Path: "/etc/x", Source: "https://example.com/x"},
	}}

	cp.resolveFileSources("agent-1", &state)

	if len(state.Files) != 1 || state.Files[0].Name != "plain" || state.Files[0].Content != "keep" {
		t.Fatalf("expected only the plain file to survive, got %+v", state.Files)
	}
}

// Without auth mode the file store is unavailable, so an artifact request over
// NATS is answered with an error rather than content.
func TestHandleArtifactRequestNoAuth(t *testing.T) {

	cp := NewControlplane(storage.NewMemory(), nil)

	reply := cp.handleArtifactRequest(&types.ArtifactRequest{Hash: "abc", Token: "tok"})

	if reply.Error == "" {
		t.Fatal("expected an error reply when the file store is unavailable")
	}
	if reply.Content != nil {
		t.Fatalf("expected no content, got %q", reply.Content)
	}
}
