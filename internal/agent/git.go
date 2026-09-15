package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyGitResource clones the repository on first converge, then keeps the
// working tree at the desired revision (branch, tag, or sha). It reports changed
// only when the checked-out commit actually moved.
// A tracked file edited on the host - a hotfix applied by hand, a config touched
// during an incident - makes checkout refuse, so without force_reset the
// resource fails on that host on every converge from then on and the deploy
// silently stops tracking the declared revision. Discarding those edits is
// itself a change to the host even when HEAD did not move, and reporting
// "unchanged" would hide that work was thrown away.
//
// Without fetching, only a locally known rev can be compared against. The
// fast-forward applies to the tracking branch when the rev is a branch; a tag
// or a sha has no upstream, so it is best-effort.
func applyGitResource(git types.Git, test bool) (bool, string, error) {

	if git.Repository == "" || git.Path == "" {
		return false, "", fmt.Errorf("git resource %q needs a repo and a path", git.Name)
	}

	info, err := os.Stat(filepath.Join(git.Path, ".git"))
	cloned := err == nil && info.IsDir()

	if !cloned {
		if test {
			return true, "would clone", nil
		}
		if err := runCommand("git", "clone", git.Repository, git.Path); err != nil {
			return false, "", err
		}
		if git.Revision != "" {
			if err := runCommand("git", "-C", git.Path, "checkout", git.Revision); err != nil {
				return false, "", err
			}
		}
		return true, "cloned", nil
	}

	before := gitHead(git.Path)

	dirty := git.ForceReset && gitDirty(git.Path)

	if test {
		if dirty {
			return true, "would reset", nil
		}
		if git.Revision != "" && gitResolve(git.Path, git.Revision) != before {
			return true, "would update", nil
		}
		return false, "", nil
	}

	if dirty {
		if err := runCommand("git", "-C", git.Path, "reset", "--hard", "--quiet"); err != nil {
			return false, "", err
		}
	}

	// A pinned revision already at HEAD needs no network.
	//
	// `fetch --all` ran unconditionally on every converge of an already-cloned
	// tree, before anything was compared - so every host with a `git` resource
	// hit its remote every drift interval, and a remote that was down turned an
	// otherwise-converged resource into a hard failure. That directly contradicts
	// "a converge that finds nothing to do costs almost nothing".
	//
	// Only for a revision that resolves locally to what is already checked out: a
	// tag or a sha names one commit, so if the working tree is on it there is
	// nothing a fetch could change. A branch is deliberately excluded - `main`
	// means "whatever the remote has now", and answering that does require asking.
	if !dirty && git.Revision != "" && gitResolve(git.Path, git.Revision) == before {
		return false, "", nil
	}

	if err := runCommand("git", "-C", git.Path, "fetch", "--all", "--quiet"); err != nil {
		return false, "", err
	}
	if git.Revision != "" {
		if err := runCommand("git", "-C", git.Path, "checkout", "--quiet", git.Revision); err != nil {
			return false, "", err
		}
	}
	_ = runCommand("git", "-C", git.Path, "merge", "--ff-only", "--quiet", "@{u}")

	after := gitHead(git.Path)
	if after == before {
		if dirty {
			return true, "reset", nil
		}
		return false, "", nil
	}
	return true, "updated", nil
}

// gitDirty reports whether tracked files in the working tree differ from HEAD.
// Untracked files are ignored: they do not block a checkout and reset --hard
// would not remove them anyway.
func gitDirty(path string) bool {

	output, err := probeOutput("git", "-C", path, "status", "--porcelain", "--untracked-files=no")
	if err != nil {
		return false
	}

	return strings.TrimSpace(string(output)) != ""
}

// gitHead returns the current commit sha of the working tree, or "" on error.
func gitHead(path string) string {
	return gitResolve(path, "HEAD")
}

// gitResolve returns the commit sha a revision resolves to, or "" if unknown.
func gitResolve(path, rev string) string {

	output, err := probeOutput("git", "-C", path, "rev-parse", rev)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(output))
}
