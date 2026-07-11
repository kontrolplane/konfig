package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestApplyFile(t *testing.T) {

	path := filepath.Join(t.TempDir(), "nested", "motd")
	payload := map[string]interface{}{
		"path":    path,
		"content": "welcome\n",
		"mode":    "0600",
	}

	result, err := applyFile(payload)
	if err != nil {
		t.Fatalf("first apply failed: %v", err)
	}
	if result != "changed" {
		t.Errorf("first apply = %q, want changed", result)
	}

	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("reading applied file failed: %v", err)
	}
	if string(content) != "welcome\n" {
		t.Errorf("content = %q, want %q", content, "welcome\n")
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat failed: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("mode = %v, want 0600", info.Mode().Perm())
	}

	result, err = applyFile(payload)
	if err != nil {
		t.Fatalf("second apply failed: %v", err)
	}
	if result != "unchanged" {
		t.Errorf("second apply = %q, want unchanged", result)
	}

	payload["content"] = "drifted\n"
	result, err = applyFile(payload)
	if err != nil {
		t.Fatalf("third apply failed: %v", err)
	}
	if result != "changed" {
		t.Errorf("apply after drift = %q, want changed", result)
	}
}

func TestApplyDirectory(t *testing.T) {

	path := filepath.Join(t.TempDir(), "srv", "data")
	file := types.File{Name: "data", Path: path, Ensure: "directory", Mode: "0750"}

	changed, _, err := applyFileResource(file, false)
	if err != nil {
		t.Fatalf("first apply failed: %v", err)
	}
	if !changed {
		t.Error("first apply changed=false, want true")
	}
	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		t.Fatalf("directory not created: %v", err)
	}
	if info.Mode().Perm() != 0o750 {
		t.Errorf("mode = %v, want 0750", info.Mode().Perm())
	}

	changed, _, err = applyFileResource(file, false)
	if err != nil {
		t.Fatalf("second apply failed: %v", err)
	}
	if changed {
		t.Error("second apply changed=true, want false (idempotent)")
	}
}

func TestApplySymlink(t *testing.T) {

	dir := t.TempDir()
	link := filepath.Join(dir, "link")
	target := filepath.Join(dir, "target")
	file := types.File{Name: "link", Path: link, Ensure: "symlink", Content: target}

	changed, _, err := applyFileResource(file, false)
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	if !changed {
		t.Error("apply changed=false, want true")
	}
	got, err := os.Readlink(link)
	if err != nil || got != target {
		t.Errorf("readlink = %q (%v), want %q", got, err, target)
	}

	changed, _, err = applyFileResource(file, false)
	if err != nil {
		t.Fatalf("second apply failed: %v", err)
	}
	if changed {
		t.Error("second apply changed=true, want false (idempotent)")
	}
}

func TestApplyAbsent(t *testing.T) {

	path := filepath.Join(t.TempDir(), "gone")
	if err := os.WriteFile(path, []byte("x"), 0o644); err != nil {
		t.Fatalf("fixture failed: %v", err)
	}

	file := types.File{Name: "gone", Path: path, Ensure: "absent"}

	changed, _, err := applyFileResource(file, false)
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	if !changed {
		t.Error("apply changed=false, want true")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Errorf("file still exists: %v", err)
	}

	changed, _, err = applyFileResource(file, false)
	if err != nil {
		t.Fatalf("second apply failed: %v", err)
	}
	if changed {
		t.Error("second apply changed=true, want false (idempotent)")
	}
}

func TestReadFile(t *testing.T) {

	path := filepath.Join(t.TempDir(), "motd")
	if err := os.WriteFile(path, []byte("hello\n"), 0o644); err != nil {
		t.Fatalf("writing fixture failed: %v", err)
	}

	content, err := readFile(map[string]interface{}{"path": path})
	if err != nil {
		t.Fatalf("readFile failed: %v", err)
	}
	if content != "hello\n" {
		t.Errorf("content = %q, want %q", content, "hello\n")
	}

	if _, err := readFile(map[string]interface{}{}); err == nil {
		t.Error("readFile with no path = nil error, want error")
	}

	if _, err := readFile(map[string]interface{}{"path": filepath.Join(t.TempDir(), "absent")}); err == nil {
		t.Error("readFile of missing file = nil error, want error")
	}
}
