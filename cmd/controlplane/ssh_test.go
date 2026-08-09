package main

import (
	"testing"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

func TestSSHRunnable(t *testing.T) {
	runnable := map[string]bool{"ping": true, "command": true, "package": false, "service": false, "file": false, "converge": false}
	for function, want := range runnable {
		if sshRunnable(function) != want {
			t.Errorf("sshRunnable(%q) = %v, want %v", function, sshRunnable(function), want)
		}
	}
}

func TestMatchingSSHHostsWithoutAuthDB(t *testing.T) {
	// In memory mode (no authDB) there is no ssh inventory, so a run never
	// matches ssh hosts regardless of function.
	cp := NewControlplane(storage.NewMemory(), nil)
	if hosts := cp.matchingSSHHosts(uuid.New(), types.Selector{}, "command"); hosts != nil {
		t.Errorf("expected no ssh hosts without an auth database, got %v", hosts)
	}
}
