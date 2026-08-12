package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestApplyGit(t *testing.T) {

	if !commandExists("git") {
		t.Skip("git not installed")
	}

	// Build a source repository with one commit.
	source := filepath.Join(t.TempDir(), "source")
	if err := os.MkdirAll(source, 0o755); err != nil {
		t.Fatal(err)
	}
	git := func(args ...string) {
		t.Helper()
		command := exec.Command("git", append([]string{"-C", source}, args...)...)
		command.Env = append(os.Environ(),
			"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, output)
		}
	}
	git("init", "-q")
	if err := os.WriteFile(filepath.Join(source, "README"), []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}
	git("add", "README")
	git("commit", "-q", "-m", "initial")

	dest := filepath.Join(t.TempDir(), "checkout")
	resource := types.Git{Name: "app", Repository: source, Path: dest}

	changed, message, err := applyGitResource(resource, false)
	if err != nil || !changed {
		t.Fatalf("clone: changed=%v message=%q err=%v", changed, message, err)
	}
	if _, err := os.Stat(filepath.Join(dest, "README")); err != nil {
		t.Errorf("cloned tree missing README: %v", err)
	}

	// Nothing new upstream, so a second converge is a no-op.
	changed, _, err = applyGitResource(resource, false)
	if err != nil || changed {
		t.Errorf("second converge: changed=%v err=%v, want no-op", changed, err)
	}
}
