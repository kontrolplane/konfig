package main

import (
	"os"
	"path/filepath"
	"testing"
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
