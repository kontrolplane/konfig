// Package testrepo builds a throwaway git repository for tests.
//
// Both the sync tests and the plan tests need a real repository to clone from -
// a plan's whole job is to render a ref that has not been synced, so neither can
// be tested against a fixture directory - and this is the shape they both want:
// a map of path to content, committed on main, cleaned up with the test.
package testrepo

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// Build writes files into a fresh repository and commits them on main, returning
// its path. The test is skipped when git is not on PATH.
func Build(t *testing.T, files map[string]string) string {
	t.Helper()

	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not available")
	}

	dir := t.TempDir()
	Write(t, dir, files)

	git(t, dir, "init", "--initial-branch=main")
	git(t, dir, "add", ".")
	git(t, dir, "commit", "-m", "initial")

	return dir
}

// Commit stages everything in dir and commits it, for a test that needs a second
// commit to sync or plan against.
func Commit(t *testing.T, dir, message string) {
	t.Helper()

	git(t, dir, "add", "-A")
	git(t, dir, "commit", "-m", message)
}

// git runs one git command in dir, failing the test with its output.
//
// An explicit identity: a checkout with no user.name configured, which is
// what a CI runner has, cannot commit at all.
func git(t *testing.T, dir string, args ...string) {
	t.Helper()

	command := exec.Command("git", args...)
	command.Dir = dir
	command.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=konfig", "GIT_AUTHOR_EMAIL=konfig@example.com",
		"GIT_COMMITTER_NAME=konfig", "GIT_COMMITTER_EMAIL=konfig@example.com",
	)

	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, output)
	}
}

// Write writes files into dir, creating parent directories. Separate from Build
// so a test can add a second commit to a repository it already built.
func Write(t *testing.T, dir string, files map[string]string) {
	t.Helper()

	for name, content := range files {
		path := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}
