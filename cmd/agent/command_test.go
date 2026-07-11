package main

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

func TestApplyCommandRuns(t *testing.T) {

	marker := filepath.Join(t.TempDir(), "ran")
	command := types.Command{Name: "touch", Run: "touch " + marker}

	changed, message, err := applyCommandResource(command, false)
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	if !changed || message != "ran" {
		t.Errorf("changed=%v message=%q, want true \"ran\"", changed, message)
	}
	if _, err := os.Stat(marker); err != nil {
		t.Errorf("command did not run: %v", err)
	}
}

func TestApplyCommandCreatesGuard(t *testing.T) {

	existing := filepath.Join(t.TempDir(), "done")
	if err := os.WriteFile(existing, nil, 0o644); err != nil {
		t.Fatalf("fixture failed: %v", err)
	}

	// creates points at an existing path, so the command must be skipped.
	command := types.Command{Name: "guarded", Run: "exit 1", Creates: existing}

	changed, _, err := applyCommandResource(command, false)
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	if changed {
		t.Error("changed=true, want false when creates path exists")
	}
}

func TestApplyCommandGuards(t *testing.T) {

	// unless succeeds → skip; onlyif fails → skip.
	skipUnless := types.Command{Name: "u", Run: "exit 1", Unless: "true"}
	if changed, _, err := applyCommandResource(skipUnless, false); err != nil || changed {
		t.Errorf("unless: changed=%v err=%v, want false nil", changed, err)
	}

	skipOnlyif := types.Command{Name: "o", Run: "exit 1", Onlyif: "false"}
	if changed, _, err := applyCommandResource(skipOnlyif, false); err != nil || changed {
		t.Errorf("onlyif: changed=%v err=%v, want false nil", changed, err)
	}
}

func TestApplyCommandTestMode(t *testing.T) {

	marker := filepath.Join(t.TempDir(), "should-not-exist")
	command := types.Command{Name: "dry", Run: "touch " + marker}

	changed, message, err := applyCommandResource(command, true)
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	if !changed || message != "would run" {
		t.Errorf("changed=%v message=%q, want true \"would run\"", changed, message)
	}
	if _, err := os.Stat(marker); err == nil {
		t.Error("test mode ran the command, want no side effect")
	}
}

func TestApplyCommandFailure(t *testing.T) {

	command := types.Command{Name: "fail", Run: "exit 3"}

	if _, _, err := applyCommandResource(command, false); err == nil {
		t.Error("failing command = nil error, want error")
	}
}
