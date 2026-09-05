package gitsync

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A committed symlink must not be followed. git restores the link with its target
// intact, so reading it would publish whatever the controlplane can reach (its own
// environment, the master key, the GitHub App private key) into the org's file
// store, where GET /files/{name} serves it and a converge ships it to agents.
//
// An absolute link out of the repo entirely, the /proc/self/environ shape.
func TestGatherFilesSkipsSymlinks(t *testing.T) {

	repo := t.TempDir()
	files := filepath.Join(repo, "files")
	if err := os.MkdirAll(files, 0o755); err != nil {
		t.Fatal(err)
	}

	secret := filepath.Join(repo, "outside-the-files-dir")
	if err := os.WriteFile(secret, []byte("KONFIG_MASTER_KEY=super-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(files, "motd"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, filepath.Join(files, "leak")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	if err := os.Symlink("/etc/hosts", filepath.Join(files, "hosts")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	uploads, err := GatherFiles(files)
	if err != nil {
		t.Fatalf("gatherFiles: %v", err)
	}

	if len(uploads) != 1 {
		names := []string{}
		for _, u := range uploads {
			names = append(names, u.Name)
		}
		t.Fatalf("expected only the regular file, got %d: %v", len(uploads), names)
	}
	if uploads[0].Name != "motd" {
		t.Errorf("expected motd, got %q", uploads[0].Name)
	}
	for _, u := range uploads {
		if strings.Contains(string(u.Content), "super-secret") {
			t.Fatalf("symlink target content was published in %q", u.Name)
		}
	}
}

// A directory symlink is the same hole one level up: the walk must not descend
// through it into the filesystem.
func TestGatherFilesSkipsSymlinkedDirectories(t *testing.T) {

	repo := t.TempDir()
	files := filepath.Join(repo, "files")
	outside := filepath.Join(repo, "outside")
	if err := os.MkdirAll(files, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(outside, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(outside, "secret"), []byte("secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(files, "linked")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	uploads, err := GatherFiles(files)
	if err != nil {
		t.Fatalf("gatherFiles: %v", err)
	}
	if len(uploads) != 0 {
		t.Fatalf("expected nothing through a symlinked directory, got %d", len(uploads))
	}
}

// Oversized is an error, not a skip: dropping it silently would leave every
// konfig:// reference to it resolving to nothing, so it belongs in the sync status.
func TestGatherFilesRejectsOversizedFile(t *testing.T) {

	files := filepath.Join(t.TempDir(), "files")
	if err := os.MkdirAll(files, 0o755); err != nil {
		t.Fatal(err)
	}
	big := make([]byte, maxRepoFileBytes+1)
	if err := os.WriteFile(filepath.Join(files, "huge.bin"), big, 0o644); err != nil {
		t.Fatal(err)
	}

	if _, err := GatherFiles(files); err == nil {
		t.Fatal("expected an error for a file over the size limit")
	} else if !strings.Contains(err.Error(), "huge.bin") {
		t.Errorf("error should name the offending file, got %q", err)
	}
}

// A file exactly at the limit is allowed: the bound is inclusive, so an operator
// sitting on it is not broken by an off-by-one.
func TestGatherFilesAllowsFileAtLimit(t *testing.T) {

	files := filepath.Join(t.TempDir(), "files")
	if err := os.MkdirAll(files, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(files, "exact.bin"), make([]byte, maxRepoFileBytes), 0o644); err != nil {
		t.Fatal(err)
	}

	uploads, err := GatherFiles(files)
	if err != nil {
		t.Fatalf("a file at exactly the limit should be accepted, got %v", err)
	}
	if len(uploads) != 1 || uploads[0].Size != maxRepoFileBytes {
		t.Errorf("expected one upload of %d bytes, got %+v", maxRepoFileBytes, uploads)
	}
}

// Ordinary content still syncs: the hardening must not change the happy path.
//
// Names are repo-relative and slash-separated, so a nested file keeps its
// path.
func TestGatherFilesReadsRegularFiles(t *testing.T) {

	files := filepath.Join(t.TempDir(), "files")
	if err := os.MkdirAll(filepath.Join(files, "nested"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(files, "motd"), []byte("a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(files, "nested", "conf"), []byte("b\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	uploads, err := GatherFiles(files)
	if err != nil {
		t.Fatalf("gatherFiles: %v", err)
	}
	if len(uploads) != 2 {
		t.Fatalf("expected 2 uploads, got %d", len(uploads))
	}
	found := map[string]bool{}
	for _, u := range uploads {
		found[u.Name] = true
		if u.Hash == "" {
			t.Errorf("%q has no content hash", u.Name)
		}
	}
	if !found["motd"] || !found["nested/conf"] {
		t.Errorf("unexpected names: %v", found)
	}
}
