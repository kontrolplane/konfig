package agent

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// gitCommand runs git in a directory with a deterministic identity, so the tests
// work on a host with no global git config.
func gitCommand(t *testing.T, dir string, args ...string) {

	t.Helper()

	command := exec.Command("git", append([]string{"-C", dir}, args...)...)
	command.Env = append(os.Environ(),
		"GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v: %s", args, err, output)
	}
}

// gitSourceRepository builds a repository with one commit and returns its path.
func gitSourceRepository(t *testing.T) string {

	t.Helper()

	source := filepath.Join(t.TempDir(), "source")
	if err := os.MkdirAll(source, 0o755); err != nil {
		t.Fatal(err)
	}

	gitCommand(t, source, "init", "-q")
	if err := os.WriteFile(filepath.Join(source, "README"), []byte("hi"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitCommand(t, source, "add", "README")
	gitCommand(t, source, "commit", "-q", "-m", "initial")

	return source
}

// TestApplyGit clones and checks out, then converges again with nothing new
// upstream, which must be a no-op.
func TestApplyGit(t *testing.T) {

	if !commandExists("git") {
		t.Skip("git not installed")
	}

	source := gitSourceRepository(t)

	dest := filepath.Join(t.TempDir(), "checkout")
	resource := types.Git{Name: "app", Repository: source, Path: dest}

	changed, message, err := applyGitResource(resource, false)
	if err != nil || !changed {
		t.Fatalf("clone: changed=%v message=%q err=%v", changed, message, err)
	}
	if _, err := os.Stat(filepath.Join(dest, "README")); err != nil {
		t.Errorf("cloned tree missing README: %v", err)
	}

	changed, _, err = applyGitResource(resource, false)
	if err != nil || changed {
		t.Errorf("second converge: changed=%v err=%v, want no-op", changed, err)
	}
}

// One hand-edited file in a deploy checkout used to wedge the resource forever:
// checkout refuses to overwrite local modifications, so every converge from then
// on failed and the host stopped tracking the declared revision. force_reset is
// the opt-in that recovers; with it off the behaviour must stay exactly as it was,
// because discarding an operator's work without being asked is worse.
//
// A second commit on a branch, so the checkout has a revision to move onto
// and the dirty tree has something to conflict with. An operator edits a
// tracked file on the host.
func TestApplyGitForceReset(t *testing.T) {

	if !commandExists("git") {
		t.Skip("git not installed")
	}

	source := gitSourceRepository(t)
	gitCommand(t, source, "checkout", "-q", "-b", "release")
	if err := os.WriteFile(filepath.Join(source, "README"), []byte("release\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitCommand(t, source, "commit", "-q", "-am", "release")
	gitCommand(t, source, "checkout", "-q", "-")

	cases := []struct {
		name       string
		forceReset bool
		wantErr    bool
		wantWord   string
	}{
		{name: "without force_reset a dirty tree fails the checkout", wantErr: true},
		{name: "with force_reset the edit is discarded and the revision applied", forceReset: true, wantWord: "updated"},
	}

	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {

			dest := filepath.Join(t.TempDir(), "checkout")
			resource := types.Git{Name: "app", Repository: source, Path: dest}
			if _, _, err := applyGitResource(resource, false); err != nil {
				t.Fatalf("clone: %v", err)
			}

			if err := os.WriteFile(filepath.Join(dest, "README"), []byte("hotfix\n"), 0o644); err != nil {
				t.Fatal(err)
			}

			resource.Revision = "release"
			resource.ForceReset = testCase.forceReset

			changed, message, err := applyGitResource(resource, false)
			if testCase.wantErr {
				if err == nil {
					t.Fatalf("converge succeeded on a dirty tree without force_reset: changed=%v message=%q", changed, message)
				}
				if content, _ := os.ReadFile(filepath.Join(dest, "README")); string(content) != "hotfix\n" {
					t.Errorf("local edit was discarded without force_reset: %q", content)
				}
				return
			}

			if err != nil || !changed || message != testCase.wantWord {
				t.Fatalf("converge: changed=%v message=%q err=%v, want %q", changed, message, err, testCase.wantWord)
			}
			if content, _ := os.ReadFile(filepath.Join(dest, "README")); string(content) != "release\n" {
				t.Errorf("README = %q, want the release revision checked out", content)
			}
			if changed, _, err := applyGitResource(resource, false); err != nil || changed {
				t.Errorf("converge on a clean tree at the revision: changed=%v err=%v, want no-op", changed, err)
			}
		})
	}
}

// A dirty tree reported as "unchanged" would be a lie in the other direction: the
// converge is about to throw the operator's edit away, and the dry run is where
// they get to see that before it happens.
//
// Clean tree: nothing to report.
func TestApplyGitForceResetDryRun(t *testing.T) {

	if !commandExists("git") {
		t.Skip("git not installed")
	}

	source := gitSourceRepository(t)
	dest := filepath.Join(t.TempDir(), "checkout")
	resource := types.Git{Name: "app", Repository: source, Path: dest, ForceReset: true}

	if _, _, err := applyGitResource(resource, false); err != nil {
		t.Fatalf("clone: %v", err)
	}

	if changed, _, err := applyGitResource(resource, true); err != nil || changed {
		t.Errorf("dry run on a clean tree: changed=%v err=%v, want no-op", changed, err)
	}

	if err := os.WriteFile(filepath.Join(dest, "README"), []byte("hotfix\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	changed, message, err := applyGitResource(resource, true)
	if err != nil || !changed || message != "would reset" {
		t.Fatalf("dry run on a dirty tree: changed=%v message=%q err=%v", changed, message, err)
	}
	if content, _ := os.ReadFile(filepath.Join(dest, "README")); string(content) != "hotfix\n" {
		t.Errorf("dry run reset the tree: README = %q", content)
	}
}
