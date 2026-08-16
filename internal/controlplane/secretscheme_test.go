package controlplane

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The config repo is untrusted input, so what an `env://` value may read is an
// allow-list, and konfig's own secrets are never on it.
func TestEnvValueAllowed(t *testing.T) {

	cases := []struct {
		name      string
		variable  string
		allowList string
		wantAllow bool
	}{
		{"exact match", "APP_DB_PASSWORD", "APP_DB_PASSWORD", true},
		{"one of several", "APP_TOKEN", "OTHER,APP_TOKEN,MORE", true},
		{"prefix", "APP_ANYTHING", "APP_*", true},
		{"prefix does not match another namespace", "OTHER_SECRET", "APP_*", false},
		{"not listed", "APP_TOKEN", "OTHER", false},
		{"nothing listed at all", "APP_TOKEN", "", false},
		{"blank entries ignored", "APP_TOKEN", " , ,APP_TOKEN, ", true},
		{"empty name", "", "APP_*", false},

		// The whole point: an operator opening their own namespace must not thereby
		// hand over konfig's, and a wildcard must not reach it either.
		{"master key is never readable", "KONFIG_MASTER_KEY", "KONFIG_MASTER_KEY", false},
		{"master key under a wildcard", "KONFIG_MASTER_KEY", "*", false},
		{"signing token", "JWT_SIGNING_TOKEN", "JWT_*", false},
		{"app private key", "GITHUB_APP_PRIVATE_KEY", "GITHUB_*", false},
		{"enrolment token", "AGENT_ENROLMENT_TOKEN", "AGENT_*", false},
		{"database url", "DATABASE_URL", "DATABASE_URL", false},
		{"case does not launder it", "konfig_master_key", "konfig_*", false},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			err := envValueAllowed(testCase.variable, testCase.allowList)
			if testCase.wantAllow && err != nil {
				t.Errorf("envValueAllowed(%q, %q) = %v, want allowed", testCase.variable, testCase.allowList, err)
			}
			if !testCase.wantAllow && err == nil {
				t.Errorf("envValueAllowed(%q, %q) allowed it, want refused", testCase.variable, testCase.allowList)
			}
		})
	}
}

// A file:// value may only read inside the configured root, and a symlink cannot
// be used to step out of it: the link is resolved before the containment check,
// which is the same rule readDocument applies to the config repo.
func TestFileValuePath(t *testing.T) {

	root := t.TempDir()
	outside := t.TempDir()

	inside := filepath.Join(root, "app.token")
	if err := os.WriteFile(inside, []byte("secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	shadow := filepath.Join(outside, "shadow")
	if err := os.WriteFile(shadow, []byte("root:!:x\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	escape := filepath.Join(root, "escape")
	if err := os.Symlink(shadow, escape); err != nil {
		t.Fatal(err)
	}

	resolved, err := fileValuePath(inside, root)
	if err != nil {
		t.Errorf("a file inside the root should resolve: %v", err)
	}
	if resolved == "" {
		t.Error("no path returned for a file inside the root")
	}

	if _, err := fileValuePath(shadow, root); err == nil {
		t.Error("a path outside the root was allowed")
	}
	if _, err := fileValuePath(escape, root); err == nil {
		t.Error("a symlink out of the root was followed")
	}
	if _, err := fileValuePath(filepath.Join(root, "..", filepath.Base(outside), "shadow"), root); err == nil {
		t.Error("a traversal out of the root was allowed")
	}
	if _, err := fileValuePath(inside, ""); err == nil {
		t.Error("with no root configured, nothing should be readable")
	}
	// The refusal has to name the setting, since a deployment upgrading into this
	// sees its values stop resolving and needs to know what to set.
	_, err = fileValuePath(inside, "")
	if err != nil && !strings.Contains(err.Error(), secretFileRootEnv) {
		t.Errorf("error = %q, want it to name %s", err, secretFileRootEnv)
	}
}
