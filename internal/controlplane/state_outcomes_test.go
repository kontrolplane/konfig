package controlplane

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// TestParseConvergeOutcomes classifies each resource line and ignores the
// summary, beacon, and unknown-id lines.
//
// a custom success message still counts as applied
func TestParseConvergeOutcomes(t *testing.T) {

	known := map[string]types.ResourceSource{
		"file.login-banner":  {},
		"package.curl":       {},
		"service.ssh":        {},
		"user.traefik":       {},
		"file.traefik-state": {},
	}

	report := "summary: 1 changed, 2 failed, 1 unchanged\n" +
		"file.login-banner: changed\n" +
		"package.curl: unchanged\n" +
		"service.ssh: failed (systemctl ssh start: exit status 1)\n" +
		"user.traefik: created\n" +
		"file.traefik-state: skipped (requisite user.traefik failed)\n" +
		"beacons: 1 configured\n" +
		"service.unknown: changed"

	got := parseConvergeOutcomes(report, known)

	want := map[string]string{
		"file.login-banner":  "applied",
		"package.curl":       "unchanged",
		"service.ssh":        "failed",
		"user.traefik":       "applied",
		"file.traefik-state": "skipped",
	}
	if len(got) != len(want) {
		t.Fatalf("got %d outcomes, want %d: %v", len(got), len(want), got)
	}
	for id, status := range want {
		if got[id] != status {
			t.Errorf("%s: got %q, want %q", id, got[id], status)
		}
	}
	if _, leaked := got["service.unknown"]; leaked {
		t.Error("an id not in the desired state should be ignored")
	}
}

// TestConvergeCounts tallies changed, already-managed and not-applied
// (failed/skipped) resources, ignoring summary and note lines.
//
// A converge that found the host already matching is all-managed with
// nothing changed: the case a console reports as "unchanged" rather than as
// work. A fast no-op report has no per-resource lines: every count is zero,
// which is what marks it as not a real converge.
func TestConvergeCounts(t *testing.T) {
	report := "summary: 1 changed, 1 failed, 1 skipped, 1 unchanged\n" +
		"file.a: changed\n" +
		"package.b: unchanged\n" +
		"service.c: failed (boom)\n" +
		"file.d: skipped (requisite service.c failed)\n" +
		"beacons: 1 configured"

	tally := convergeCounts(report)
	if tally.changed != 1 || tally.managed != 1 || tally.notApplied != 2 {
		t.Fatalf("got %+v, want changed=1 managed=1 notApplied=2", tally)
	}
	if tally.applied() != 2 || tally.total() != 4 {
		t.Fatalf("got applied=%d total=%d, want 2 and 4", tally.applied(), tally.total())
	}

	quiet := convergeCounts("summary: 0 changed, 0 failed, 2 unchanged\n" +
		"file.a: unchanged\n" +
		"package.b: unchanged")
	if quiet.changed != 0 || quiet.managed != 2 || quiet.notApplied != 0 {
		t.Fatalf("got %+v, want changed=0 managed=2 notApplied=0", quiet)
	}

	if empty := convergeCounts("no-op: desired state unchanged since last converge (fast path)"); empty.total() != 0 {
		t.Fatalf("no-op report should count 0 in total, got %+v", empty)
	}
}

// TestAgentsConvergeSummaryShape pins the payload the fleet list and the agent
// overview read. They render each agent's outcome from these three keys, and a
// missing one is not a visible failure server-side: the console silently loses
// the counts (it read "NaN applied" on every row when `changed` and `managed`
// were introduced against an older controlplane), so the field names and the
// changed-vs-managed split are part of the contract, not an implementation
// detail of the handler.
//
// A converge that found the host already matching: nothing changed, nothing
// failed. This is the steady-state case the console reports as "unchanged".
// Decoded into a map rather than a struct so a renamed json tag fails here
// instead of quietly zeroing the field the console reads.
func TestAgentsConvergeSummaryShape(t *testing.T) {

	memory := storage.NewFake()
	if err := memory.CreateAgent(t.Context(), &types.Agent{Id: "agent-1", Name: "web-01"}); err != nil {
		t.Fatal(err)
	}
	if err := memory.CreateTask(t.Context(), &types.Task{
		Id:       "task-1",
		AgentId:  "agent-1",
		TaskType: "state",
		Result: "summary: 0 changed, 0 failed, 2 unchanged\n" +
			"file.motd: unchanged\n" +
			"package.curl: unchanged",
		CreatedAt: time.Now(),
	}); err != nil {
		t.Fatal(err)
	}

	cp := &Controlplane{storage: memory}
	recorder := httptest.NewRecorder()
	cp.agentsConvergeSummary(recorder, httptest.NewRequest(http.MethodGet, "/agents/converge-summary", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", recorder.Code)
	}

	var out map[string]map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &out); err != nil {
		t.Fatalf("decoding the summary: %v (body %s)", err, recorder.Body.String())
	}
	summary, ok := out["agent-1"]
	if !ok {
		t.Fatalf("no summary for agent-1: %v", out)
	}
	for key, want := range map[string]float64{"changed": 0, "managed": 2, "not_applied": 0} {
		got, present := summary[key]
		if !present {
			t.Errorf("summary is missing %q: %v", key, summary)
			continue
		}
		if got != want {
			t.Errorf("%s = %v, want %v", key, got, want)
		}
	}
	if summary["converged_at"] == nil {
		t.Error("converged_at should carry the task's time")
	}
}

// noopReport is what the agent's fast path writes: it hashed the state it was
// sent, found it identical to the one it last converged clean, skipped the check
// pass, and so has no per-resource lines to report.
const noopReport = "no-op: desired state unchanged since last converge (fast path)"

func stateTask(id string, minutesAgo int, report string) *types.Task {
	return &types.Task{
		Id:        id,
		AgentId:   "agent-1",
		TaskType:  "state",
		Result:    report,
		CreatedAt: time.Now().Add(-time.Duration(minutesAgo) * time.Minute),
	}
}

// TestLatestConvergeSeesAFastPathFleet is the regression for an agent that was
// converging perfectly every ten seconds and reading as "not converged" in the
// console. On a steady fleet the fast path is almost every converge, so a window
// of ten can hold nothing else; the old helper skipped every one of them looking
// for resource lines and returned nothing at all.
//
// The time an operator wants is the last time the agent confirmed its
// state, not the last time something changed.
func TestLatestConvergeSeesAFastPathFleet(t *testing.T) {

	t.Run("only fast-path no-ops still count as converged", func(t *testing.T) {
		newest, counted, tally := latestConverge([]*types.Task{
			stateTask("t3", 0, noopReport),
			stateTask("t2", 1, noopReport),
			stateTask("t1", 2, noopReport),
		})

		if newest == nil {
			t.Fatal("no converge found: an agent converging every ten seconds reads as never converged")
		}
		if newest.Id != "t3" {
			t.Errorf("newest = %s, want the most recent converge t3", newest.Id)
		}
		if counted != nil {
			t.Errorf("counted = %s, want none: a no-op has no resource lines", counted.Id)
		}
		if tally.total() != 0 {
			t.Errorf("tally = %+v, want empty", tally)
		}
	})

	t.Run("the newest converge times it, the newest counted one sizes it", func(t *testing.T) {
		real := "summary: 0 changed, 0 failed, 0 skipped, 2 unchanged\nfile.motd: unchanged\npackage.curl: unchanged"

		newest, counted, tally := latestConverge([]*types.Task{
			stateTask("noop-2", 0, noopReport),
			stateTask("noop-1", 1, noopReport),
			stateTask("real", 5, real),
		})

		if newest == nil || newest.Id != "noop-2" {
			t.Errorf("newest = %v, want the most recent converge", newest)
		}
		if counted == nil || counted.Id != "real" {
			t.Errorf("counted = %v, want the newest converge with resource lines", counted)
		}
		if tally.managed != 2 {
			t.Errorf("managed = %d, want 2 from the counted converge", tally.managed)
		}
	})

	t.Run("a dry run is never mistaken for a converge", func(t *testing.T) {
		dryRun := stateTask("test", 0, "summary: 2 changed, 0 failed, 0 skipped, 0 unchanged\nfile.motd: would change")
		dryRun.Payload = map[string]interface{}{"test": true}

		newest, counted, _ := latestConverge([]*types.Task{dryRun})
		if newest != nil || counted != nil {
			t.Error("a dry run was counted: `konfig test` describes a fleet nobody applied")
		}
	})

	t.Run("nothing at all", func(t *testing.T) {
		if newest, counted, _ := latestConverge(nil); newest != nil || counted != nil {
			t.Error("an agent with no state tasks should report no converge")
		}
	})
}

// And end to end: the endpoint the fleet list reads must answer for an agent
// whose whole history is fast-path no-ops, sizing it from the state konfig last
// dispatched, since the report cannot say.
func TestConvergeSummaryForAFastPathAgent(t *testing.T) {

	memory := storage.NewFake()
	if err := memory.CreateAgent(t.Context(), &types.Agent{Id: "agent-1", Name: "web-01"}); err != nil {
		t.Fatal(err)
	}
	if err := memory.CreateTask(t.Context(), &types.Task{
		Id: "task-1", AgentId: "agent-1", TaskType: "state",
		Result: noopReport, CreatedAt: time.Now(),
	}); err != nil {
		t.Fatal(err)
	}

	cp := NewControlplane(memory, nil)
	cp.dispatched.set(t.Context(), "agent-1", types.DesiredState{
		Files:    []types.File{{Name: "motd", Path: "/etc/motd"}},
		Packages: []types.Package{{Name: "curl"}},
		Services: []types.Service{{Name: "ssh"}},
	})

	recorder := httptest.NewRecorder()
	cp.agentsConvergeSummary(recorder, httptest.NewRequest(http.MethodGet, "/agents/converge-summary", nil))

	var out map[string]map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &out); err != nil {
		t.Fatalf("decoding: %v (body %s)", err, recorder.Body.String())
	}

	summary, ok := out["agent-1"]
	if !ok {
		t.Fatalf("no summary for an agent whose converges were all fast-path no-ops: %v", out)
	}
	if summary["changed"] != float64(0) || summary["not_applied"] != float64(0) {
		t.Errorf("summary = %v, want nothing changed and nothing out of place", summary)
	}
	if summary["managed"] != float64(3) {
		t.Errorf("managed = %v, want the 3 resources konfig last dispatched", summary["managed"])
	}
	if summary["converged_at"] == nil {
		t.Error("converged_at is nil: the agent did converge, it just had nothing to do")
	}
}
