package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestRevealExternalSecrets resolves env:// and file:// markers, leaves a missing
// one as its literal (fail closed), and checks the resolved plaintext is then
// scrubbed from a task report.
func TestRevealExternalSecrets(t *testing.T) {

	t.Setenv("KONFIG_TEST_SECRET", "env-secret")
	path := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(path, []byte("file-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	cp := &Controlplane{}
	agent := &types.Agent{ID: "a1"}
	merged := map[string]string{
		"from_env":  "env://KONFIG_TEST_SECRET",
		"from_file": "file://" + path,
		"missing":   "env://KONFIG_DEFINITELY_UNSET",
		"plain":     "not-a-secret",
	}

	cp.revealSecrets(agent, merged)

	if merged["from_env"] != "env-secret" {
		t.Errorf("env:// not resolved: %q", merged["from_env"])
	}
	if merged["from_file"] != "file-secret" {
		t.Errorf("file:// not resolved (or newline kept): %q", merged["from_file"])
	}
	if merged["missing"] != "env://KONFIG_DEFINITELY_UNSET" {
		t.Errorf("a missing source should fail closed to its literal, got %q", merged["missing"])
	}
	if merged["plain"] != "not-a-secret" {
		t.Errorf("a plain value should be untouched: %q", merged["plain"])
	}

	// The resolved plaintexts are redacted from that agent's task output.
	scrubbed := cp.scrubSecrets("a1", "log: env-secret and file-secret leaked")
	if scrubbed != "log: [redacted] and [redacted] leaked" {
		t.Errorf("secrets not scrubbed from report: %q", scrubbed)
	}
}
