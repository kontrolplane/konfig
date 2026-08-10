package main

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestParseConvergeOutcomes classifies each resource line and ignores the
// summary, beacon, and unknown-id lines.
func TestParseConvergeOutcomes(t *testing.T) {

	known := map[string]types.ResourceSource{
		"file.login-banner":  {},
		"package.curl":       {},
		"service.ssh":        {},
		"user.traefik":       {},
		"file.traefik-state": {},
	}

	report := "summary: 1 changed, 2 failed, 1 unchanged\n" +
		"file.login-banner: changed\n" +
		"package.curl: unchanged\n" +
		"service.ssh: failed (systemctl ssh start: exit status 1)\n" +
		"user.traefik: created\n" +
		"file.traefik-state: skipped (requisite user.traefik failed)\n" +
		"beacons: 1 configured\n" +
		"service.unknown: changed" // not in known, must be ignored

	got := parseConvergeOutcomes(report, known)

	want := map[string]string{
		"file.login-banner":  "applied",
		"package.curl":       "unchanged",
		"service.ssh":        "failed",
		"user.traefik":       "applied", // a custom success message still counts as applied
		"file.traefik-state": "skipped",
	}
	if len(got) != len(want) {
		t.Fatalf("got %d outcomes, want %d: %v", len(got), len(want), got)
	}
	for id, status := range want {
		if got[id] != status {
			t.Errorf("%s: got %q, want %q", id, got[id], status)
		}
	}
	if _, leaked := got["service.unknown"]; leaked {
		t.Error("an id not in the desired state should be ignored")
	}
}
