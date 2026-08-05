package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
)

func TestGatherFiles(t *testing.T) {

	dir := t.TempDir()
	filesDir := filepath.Join(dir, "files")
	if err := os.MkdirAll(filepath.Join(filesDir, "nginx"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filesDir, "motd"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filesDir, "nginx", "nginx.conf"), []byte("worker_processes 1;"), 0o644); err != nil {
		t.Fatal(err)
	}

	uploads, err := gatherFiles(filesDir)
	if err != nil {
		t.Fatalf("gatherFiles failed: %v", err)
	}
	if len(uploads) != 2 {
		t.Fatalf("got %d uploads, want 2", len(uploads))
	}

	byName := map[string]string{}
	for _, upload := range uploads {
		byName[upload.Name] = string(upload.Content)
		sum := sha256.Sum256(upload.Content)
		if upload.Hash != hex.EncodeToString(sum[:]) {
			t.Errorf("bad hash for %q", upload.Name)
		}
	}

	// Nested files keep a slash-separated path relative to files/.
	if byName["motd"] != "hello\n" || byName["nginx/nginx.conf"] != "worker_processes 1;" {
		t.Fatalf("unexpected uploads: %+v", byName)
	}
}

func TestGatherFilesNoDir(t *testing.T) {
	uploads, err := gatherFiles(filepath.Join(t.TempDir(), "files"))
	if err != nil {
		t.Fatalf("expected nil error for missing dir, got %v", err)
	}
	if len(uploads) != 0 {
		t.Fatalf("expected no uploads, got %d", len(uploads))
	}
}

func TestReconcileDeletes(t *testing.T) {

	web := uuid.New()
	db := uuid.New()
	existing := map[string]uuid.UUID{"web": web, "db": db}

	// "web" is still declared, "db" is not: only "db" is deleted.
	deletes := reconcileDeletes(existing, map[string]bool{"web": true})
	if len(deletes) != 1 || deletes[0] != db {
		t.Fatalf("expected only db (%s) deleted, got %v", db, deletes)
	}

	// Everything declared: nothing deleted.
	if got := reconcileDeletes(existing, map[string]bool{"web": true, "db": true}); len(got) != 0 {
		t.Fatalf("expected no deletes, got %v", got)
	}

	// Nothing declared (empty/absent manifest reconcile): all deleted.
	if got := reconcileDeletes(existing, map[string]bool{}); len(got) != 2 {
		t.Fatalf("expected both deleted, got %v", got)
	}
}
