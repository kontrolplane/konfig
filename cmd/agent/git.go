package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyGitResource clones the repository on first converge, then keeps the
// working tree at the desired revision (branch, tag, or sha). It reports changed
// only when the checked-out commit actually moved.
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

	if test {
		// Without fetching we can only compare against a locally known rev.
		if git.Revision != "" && gitResolve(git.Path, git.Revision) != before {
			return true, "would update", nil
		}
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
	// Fast-forward to the tracking branch when the rev is a branch; a tag or sha
	// has no upstream, so this is best-effort.
	_ = exec.Command("git", "-C", git.Path, "merge", "--ff-only", "--quiet", "@{u}").Run()

	after := gitHead(git.Path)
	if after == before {
		return false, "", nil
	}
	return true, "updated", nil
}

// gitHead returns the current commit sha of the working tree, or "" on error.
func gitHead(path string) string {
	return gitResolve(path, "HEAD")
}

// gitResolve returns the commit sha a revision resolves to, or "" if unknown.
func gitResolve(path, rev string) string {

	output, err := exec.Command("git", "-C", path, "rev-parse", rev).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(output))
}
