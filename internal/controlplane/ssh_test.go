package controlplane

import (
	"testing"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

func TestSSHRunnable(t *testing.T) {
	runnable := map[string]bool{"ping": true, "command": true, "converge": true, "package": false, "service": false, "file": false}
	for function, want := range runnable {
		if sshRunnable(function) != want {
			t.Errorf("sshRunnable(%q) = %v, want %v", function, sshRunnable(function), want)
		}
	}
}

func TestMatchingSSHHostsConvergeNeedsApplier(t *testing.T) {
	// converge over ssh needs the applier binary; without it configured, ssh
	// hosts sit out a converge (even though ping/command would still run).
	cp := &Controlplane{}
	if hosts := cp.matchingSSHHosts(uuid.New(), types.Selector{}, "converge"); hosts != nil {
		t.Errorf("expected no ssh hosts for converge without an applier, got %v", hosts)
	}
}

func TestMergeFacts(t *testing.T) {
	// Reported host facts overlay declared facts: os/arch win from the host,
	// role/environment remain from the declaration.
	declared := map[string]string{"role": "database", "environment": "production", "arch": "wrong"}
	merged := mergeFacts(declared, `{"os":"linux","arch":"arm64"}`)
	if merged["role"] != "database" || merged["environment"] != "production" {
		t.Errorf("declared facts should survive: %v", merged)
	}
	if merged["os"] != "linux" || merged["arch"] != "arm64" {
		t.Errorf("reported facts should win: %v", merged)
	}
	// Malformed reported JSON leaves the declared facts untouched.
	if got := mergeFacts(declared, "not json"); got["arch"] != "wrong" {
		t.Errorf("bad reported json should not clobber declared facts: %v", got)
	}
}

func TestInlineFileSourcesDropsUnsupported(t *testing.T) {
	cp := &Controlplane{}
	state := types.DesiredState{Files: []types.File{
		{Name: "plain", Path: "/a", Content: "x"},
		{Name: "bad", Path: "/b", Source: "https://example.com/f"},
	}}
	cp.inlineFileSources(uuid.New(), &state)
	if len(state.Files) != 1 || state.Files[0].Name != "plain" {
		t.Errorf("a file with a non-konfig:// source should be dropped, got %v", state.Files)
	}
}

func TestMatchingSSHHostsWithoutAuthDB(t *testing.T) {
	// In memory mode (no authDB) there is no ssh inventory, so a run never
	// matches ssh hosts regardless of function.
	cp := NewControlplane(storage.NewFake(), nil)
	if hosts := cp.matchingSSHHosts(uuid.New(), types.Selector{}, "command"); hosts != nil {
		t.Errorf("expected no ssh hosts without an auth database, got %v", hosts)
	}
}
