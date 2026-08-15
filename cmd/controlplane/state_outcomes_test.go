package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// TestParseConvergeOutcomes classifies each resource line and ignores the
// summary, beacon, and unknown-id lines.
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
		"service.unknown: changed" // not in known, must be ignored

	got := parseConvergeOutcomes(report, known)

	want := map[string]string{
		"file.login-banner":  "applied",
		"package.curl":       "unchanged",
		"service.ssh":        "failed",
		"user.traefik":       "applied", // a custom success message still counts as applied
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

	// A converge that found the host already matching is all-managed with nothing
	// changed: the case a console reports as "unchanged" rather than as work.
	quiet := convergeCounts("summary: 0 changed, 0 failed, 2 unchanged\n" +
		"file.a: unchanged\n" +
		"package.b: unchanged")
	if quiet.changed != 0 || quiet.managed != 2 || quiet.notApplied != 0 {
		t.Fatalf("got %+v, want changed=0 managed=2 notApplied=0", quiet)
	}

	// A fast no-op report has no per-resource lines: every count is zero, which is
	// what marks it as not a real converge.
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
func TestAgentsConvergeSummaryShape(t *testing.T) {

	memory := storage.NewMemory()
	if err := memory.CreateAgent(&types.Agent{Id: "agent-1", Name: "web-01"}); err != nil {
		t.Fatal(err)
	}
	// A converge that found the host already matching: nothing changed, nothing
	// failed. This is the steady-state case the console reports as "unchanged".
	if err := memory.CreateTask(&types.Task{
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

	// Decoded into a map rather than a struct so a renamed json tag fails here
	// instead of quietly zeroing the field the console reads.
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
