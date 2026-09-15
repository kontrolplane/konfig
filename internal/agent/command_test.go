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

// The guards are the runner's, not the applier's, so they are tested through
// runState.
//
// Calling applyCommandResource directly is what let the shadowed-field bug
// survive: types.Command re-declared creates/unless/only_if at depth zero, the
// HCL parser filled those and passed empty strings for the embedded ones, and
// tests like this one passed against a copy of the guard logic the runner never
// reached. Deleting that copy as redundant would have un-guarded every command
// in the fleet with the suite still green.
//
// A satisfied guard is an unchanged no-op rather than a skip - skip is reserved
// for a resource blocked by a failed requisite - and the classifiers key on the
// verdict, so it is asserted exactly.
func TestCommandGuardsAreHonouredByTheRunner(t *testing.T) {

	existing := filepath.Join(t.TempDir(), "done")
	if err := os.WriteFile(existing, nil, 0o644); err != nil {
		t.Fatalf("fixture failed: %v", err)
	}

	cases := map[string]types.Requisites{
		"creates": {Creates: existing},
		"unless":  {Unless: "true"},
		"only_if": {OnlyIf: "false"},
	}

	for name, guard := range cases {
		t.Run(name, func(t *testing.T) {
			// `exit 1` so a guard that is not honoured fails the resource
			// loudly rather than quietly reporting a change.
			desired := types.DesiredState{Commands: []types.Command{
				{Name: "guarded", Run: "exit 1", Requisites: guard},
			}}

			report, err := runState(desired, false)
			if err != nil {
				t.Fatalf("runState: %v", err)
			}
			if len(report.Results) != 1 {
				t.Fatalf("results = %d, want 1", len(report.Results))
			}

			result := report.Results[0]
			if result.Verdict != types.VerdictUnchanged {
				t.Errorf("verdict = %q reason = %q, want unchanged: the guard holds, so the command must not run",
					result.Verdict, result.Reason)
			}
			if report.Changed != 0 {
				t.Errorf("changed = %d, want 0", report.Changed)
			}
			// The doubled verdict the shadowing produced: the applier shaped a
			// message like a verdict and the runner wrapped it again, so an
			// operator read "unchanged (unchanged (creates exists))".
			if strings.Contains(result.Reason, "unchanged (unchanged") {
				t.Errorf("reason = %q, want one verdict rather than two", result.Reason)
			}
		})
	}
}

// An unguarded command still runs on every converge, which is the escape
// hatch's documented contract rather than a bug. Pinned because the guard work
// above must not turn "no guard" into "never runs".
func TestAnUnguardedCommandRunsEveryTime(t *testing.T) {

	marker := filepath.Join(t.TempDir(), "count")
	desired := types.DesiredState{Commands: []types.Command{
		{Name: "tick", Run: "echo x >> " + marker},
	}}

	for pass := 1; pass <= 3; pass++ {
		report, err := runState(desired, false)
		if err != nil {
			t.Fatalf("pass %d: %v", pass, err)
		}
		if report.Changed != 1 {
			t.Errorf("pass %d: changed = %d, want 1", pass, report.Changed)
		}
	}

	body, err := os.ReadFile(marker)
	if err != nil {
		t.Fatal(err)
	}
	if runs := strings.Count(string(body), "x"); runs != 3 {
		t.Errorf("ran %d times across 3 converges, want 3", runs)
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
