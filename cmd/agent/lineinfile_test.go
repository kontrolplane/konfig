package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestReconcileLine(t *testing.T) {

	present := types.LineInFile{Line: "10.0.0.1 db", Ensure: "present"}

	// Appended to an empty file.
	got, changed := reconcileLine("", present)
	if !changed || got != "10.0.0.1 db\n" {
		t.Errorf("append to empty: got %q changed=%v", got, changed)
	}

	// Idempotent when already present.
	_, changed = reconcileLine("foo\n10.0.0.1 db\n", present)
	if changed {
		t.Error("already present: changed=true, want false")
	}

	// Appended to existing content.
	got, changed = reconcileLine("foo\n", present)
	if !changed || got != "foo\n10.0.0.1 db\n" {
		t.Errorf("append: got %q changed=%v", got, changed)
	}

	// Removed when absent.
	absent := types.LineInFile{Line: "10.0.0.1 db", Ensure: "absent"}
	got, changed = reconcileLine("foo\n10.0.0.1 db\nbar\n", absent)
	if !changed || got != "foo\nbar\n" {
		t.Errorf("remove: got %q changed=%v", got, changed)
	}

	// Absent is idempotent when the line is not there.
	_, changed = reconcileLine("foo\n", absent)
	if changed {
		t.Error("absent when missing: changed=true, want false")
	}
}

func TestApplyLineInFile(t *testing.T) {

	path := filepath.Join(t.TempDir(), "nested", "hosts")
	line := types.LineInFile{Name: "db", Path: path, Line: "10.0.0.1 db", Ensure: "present"}

	changed, _, err := applyLineInFileResource(line, false)
	if err != nil || !changed {
		t.Fatalf("apply: changed=%v err=%v", changed, err)
	}

	content, _ := os.ReadFile(path)
	if string(content) != "10.0.0.1 db\n" {
		t.Errorf("content = %q", content)
	}

	changed, _, err = applyLineInFileResource(line, false)
	if err != nil || changed {
		t.Errorf("second apply: changed=%v err=%v, want idempotent", changed, err)
	}
}
