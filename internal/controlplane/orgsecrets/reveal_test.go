package orgsecrets

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestRevealExternalSecrets resolves env:// and file:// markers, leaves a missing
// one as its literal (fail closed), and checks the resolved plaintext is then
// scrubbed from a task report.
//
// Both schemes are closed until a deployment opens them, so the test opens
// them the way an operator would. The zero value: secrets disabled, which
// is all these cases need - both are about the env:// and file:// schemes,
// neither of which touches a keypair or a database. The resolved plaintexts
// are redacted from that agent's task output.
func TestRevealExternalSecrets(t *testing.T) {

	t.Setenv("KONFIG_TEST_SECRET", "env-secret")
	root := t.TempDir()
	t.Setenv(secretEnvAllowEnv, "KONFIG_TEST_*")
	t.Setenv(secretFileRootEnv, root)

	path := filepath.Join(root, "token")
	if err := os.WriteFile(path, []byte("file-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var resolver Resolver
	agent := &types.Agent{Id: "a1"}
	merged := map[string]string{
		"from_env":  "env://KONFIG_TEST_SECRET",
		"from_file": "file://" + path,
		"missing":   "env://KONFIG_DEFINITELY_UNSET",
		"plain":     "not-a-secret",
	}

	resolver.Reveal(t.Context(), agent, merged)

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

	scrubbed := resolver.Scrub("a1", "log: env-secret and file-secret leaked")
	if scrubbed != "log: [redacted] and [redacted] leaked" {
		t.Errorf("secrets not scrubbed from report: %q", scrubbed)
	}
}

// TestRevealRefusesUnlistedSources is the exfiltration case. The config repo is
// untrusted input: a `value` block naming one of konfig's own variables, or a path
// outside the configured root, must be left as its literal rather than resolved
// into an agent's state.
//
// The zero value: secrets disabled, which is all these cases need - both
// are about the env:// and file:// schemes, neither of which touches a
// keypair or a database. And nothing refused may reach the scrubber, which
// would otherwise redact the literal marker and hide that it was refused.
func TestRevealRefusesUnlistedSources(t *testing.T) {

	t.Setenv("KONFIG_MASTER_KEY", "the-key-that-wraps-every-org-secret")
	t.Setenv("APP_TOKEN", "app-secret")
	root := t.TempDir()
	t.Setenv(secretEnvAllowEnv, "APP_*")
	t.Setenv(secretFileRootEnv, root)

	outside := filepath.Join(t.TempDir(), "shadow")
	if err := os.WriteFile(outside, []byte("root:!:x\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	var resolver Resolver
	merged := map[string]string{
		"listed":     "env://APP_TOKEN",
		"master_key": "env://KONFIG_MASTER_KEY",
		"unlisted":   "env://OTHER_TOKEN",
		"escape":     "file://" + outside,
	}

	resolver.Reveal(t.Context(), &types.Agent{Id: "a1"}, merged)

	if merged["listed"] != "app-secret" {
		t.Errorf("an allow-listed variable should resolve: %q", merged["listed"])
	}
	if merged["master_key"] != "env://KONFIG_MASTER_KEY" {
		t.Error("the master key was resolved into an agent's state")
	}
	if merged["unlisted"] != "env://OTHER_TOKEN" {
		t.Errorf("an unlisted variable was resolved: %q", merged["unlisted"])
	}
	if merged["escape"] != "file://"+outside {
		t.Errorf("a path outside the root was resolved: %q", merged["escape"])
	}

	if scrubbed := resolver.Scrub("a1", "the-key-that-wraps-every-org-secret"); scrubbed != "the-key-that-wraps-every-org-secret" {
		t.Error("a refused value was recorded as a resolved plaintext")
	}
}
