package agent

import (
	"os"
	"path/filepath"
	"strings"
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

	// creates points at an existing path, so the desired state already holds:
	// an unchanged no-op, not a skip (skip is reserved for a failed requisite).
	// The classifiers key on this "unchanged" prefix, so assert it exactly.
	command := types.Command{Name: "guarded", Run: "exit 1", Creates: existing}

	changed, message, err := applyCommandResource(command, false)
	if err != nil {
		t.Fatalf("apply failed: %v", err)
	}
	if changed {
		t.Error("changed=true, want false when creates path exists")
	}
	if !strings.HasPrefix(message, "unchanged") {
		t.Errorf("message=%q, want an \"unchanged\" verdict when the guard holds", message)
	}
}

func TestApplyCommandGuards(t *testing.T) {

	// A satisfied guard is an unchanged no-op: unless succeeds, or onlyif fails.
	unlessHolds := types.Command{Name: "u", Run: "exit 1", Unless: "true"}
	if changed, message, err := applyCommandResource(unlessHolds, false); err != nil || changed || !strings.HasPrefix(message, "unchanged") {
		t.Errorf("unless: changed=%v message=%q err=%v, want false \"unchanged...\" nil", changed, message, err)
	}

	onlyifFails := types.Command{Name: "o", Run: "exit 1", OnlyIf: "false"}
	if changed, message, err := applyCommandResource(onlyifFails, false); err != nil || changed || !strings.HasPrefix(message, "unchanged") {
		t.Errorf("onlyif: changed=%v message=%q err=%v, want false \"unchanged...\" nil", changed, message, err)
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
