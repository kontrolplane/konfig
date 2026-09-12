package controlplane

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The gate's job is to say "not yet" while a host is on its way down or on its
// way back, and every one of its failure modes is an availability failure: a gate
// that passes too early takes the next slice of a service down behind a tier that
// never came back.

func gatedControlplane(t *testing.T) *Controlplane {
	t.Helper()
	return NewControlplane(storage.NewFake(), nil)
}

func onlineAgent(t *testing.T, cp *Controlplane, id string, lastSeen time.Time) *types.Agent {

	t.Helper()

	agent := &types.Agent{Id: id, Name: id, Status: types.AgentStatusOnline, LastSeen: lastSeen}
	if err := cp.storage.CreateAgent(t.Context(), agent); err != nil {
		t.Fatal(err)
	}
	return agent
}

// stateTask records a converge for an agent, optionally with a failed resource in
// its report.
func recordStateTask(t *testing.T, cp *Controlplane, agentId string, at time.Time, status types.TaskStatus, failed int) {

	t.Helper()

	report, err := json.Marshal(types.StateReport{Failed: failed, Changed: 1})
	if err != nil {
		t.Fatal(err)
	}

	task := &types.Task{
		Id: fmt.Sprintf("%s-%d", agentId, at.UnixNano()), AgentId: agentId,
		TaskType: "state", Status: status, CreatedAt: at, Report: report,
	}
	if err := cp.storage.CreateTask(t.Context(), task); err != nil {
		t.Fatal(err)
	}
}

// The case the gate exists for. A host that answered its reboot task is still
// online for a moment afterwards, and a gate reading liveness alone would pass on
// the heartbeat it sent just before going down - dispatching the next wave into
// a service that is about to lose this one.
//
// Heard from a second *before* the wave finished: exactly the stale
// heartbeat a rebooting host leaves behind. And once it is back and
// heartbeating again, it does.
func TestAHostAboutToRebootDoesNotSatisfyTheGate(t *testing.T) {

	cp := gatedControlplane(t)
	waveFinished := time.Now()

	onlineAgent(t, cp, "web-01", waveFinished.Add(-time.Second))

	if cp.agentHealthy(t.Context(), "web-01", types.Wait{For: types.WaitForOnline}, waveFinished) {
		t.Error("a host last heard from before the wave finished satisfied the gate")
	}

	agent, _ := cp.storage.GetAgent(t.Context(), "web-01")
	agent.LastSeen = waveFinished.Add(30 * time.Second)
	cp.storage.UpdateAgentStatus(t.Context(), "web-01", types.AgentStatusOnline)
	if err := cp.storage.CreateAgent(t.Context(), agent); err != nil {
		t.Fatal(err)
	}
	if !cp.agentHealthy(t.Context(), "web-01", types.Wait{For: types.WaitForOnline}, waveFinished) {
		t.Error("a host that came back and heartbeated did not satisfy the gate")
	}
}

func TestAnOfflineHostDoesNotSatisfyTheGate(t *testing.T) {

	cp := gatedControlplane(t)
	waveFinished := time.Now()

	onlineAgent(t, cp, "web-01", waveFinished.Add(time.Minute))
	cp.storage.UpdateAgentStatus(t.Context(), "web-01", types.AgentStatusOffline)

	if cp.agentHealthy(t.Context(), "web-01", types.Wait{For: types.WaitForOnline}, waveFinished) {
		t.Error("an offline host satisfied the gate")
	}
}

// A host the controlplane can no longer find is not a host that came back.
// Treating a missing record as "fine" would let a gate pass on a fleet that
// shrank underneath it.
func TestAMissingHostDoesNotSatisfyTheGate(t *testing.T) {

	cp := gatedControlplane(t)

	if cp.agentHealthy(t.Context(), "never-existed", types.Wait{For: types.WaitForOnline}, time.Now()) {
		t.Error("an agent the controlplane cannot find satisfied the gate")
	}
}

// `converged` is the stronger gate, and it is what a patched host has to reach:
// back *and* running what it is supposed to run.
//
// The converge that matters is one *after* the wave. An old green converge
// says nothing about the host that just rebooted. The one a task status
// alone gets wrong: a converge where nine resources changed and one failed
// is stored as completed with a report that says otherwise, and that host
// is exactly the one the next wave must not be dispatched behind.
func TestConvergedNeedsAGreenConvergeAfterTheWave(t *testing.T) {

	waveFinished := time.Now()
	gate := types.Wait{For: types.WaitForConverged}

	cases := []struct {
		name    string
		arrange func(*Controlplane)
		want    bool
	}{
		{
			name:    "back but has not converged yet",
			arrange: func(cp *Controlplane) {},
			want:    false,
		},
		{
			name: "only a converge from before the wave",
			arrange: func(cp *Controlplane) {
				recordStateTask(t, cp, "web-01", waveFinished.Add(-time.Hour), types.TaskStatusCompleted, 0)
			},
			want: false,
		},
		{
			name: "converged clean after the wave",
			arrange: func(cp *Controlplane) {
				recordStateTask(t, cp, "web-01", waveFinished.Add(time.Minute), types.TaskStatusCompleted, 0)
			},
			want: true,
		},
		{
			name: "the converge failed",
			arrange: func(cp *Controlplane) {
				recordStateTask(t, cp, "web-01", waveFinished.Add(time.Minute), types.TaskStatusFailed, 1)
			},
			want: false,
		},
		{
			name: "completed with a failed resource in the report",
			arrange: func(cp *Controlplane) {
				recordStateTask(t, cp, "web-01", waveFinished.Add(time.Minute), types.TaskStatusCompleted, 1)
			},
			want: false,
		},
		{
			name: "the converge is still running",
			arrange: func(cp *Controlplane) {
				recordStateTask(t, cp, "web-01", waveFinished.Add(time.Minute), types.TaskStatusRunning, 0)
			},
			want: false,
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cp := gatedControlplane(t)
			onlineAgent(t, cp, "web-01", waveFinished.Add(30*time.Second))
			c.arrange(cp)

			if got := cp.agentHealthy(t.Context(), "web-01", gate, waveFinished); got != c.want {
				t.Errorf("healthy = %v, want %v", got, c.want)
			}
		})
	}
}

// A non-converge task after the wave must not be mistaken for a converge: the
// reboot task itself is the obvious one, and it always completes.
func TestANonConvergeTaskIsNotAConverge(t *testing.T) {

	cp := gatedControlplane(t)
	waveFinished := time.Now()
	onlineAgent(t, cp, "web-01", waveFinished.Add(30*time.Second))

	task := &types.Task{
		Id: "reboot-1", AgentId: "web-01", TaskType: "reboot",
		Status: types.TaskStatusCompleted, CreatedAt: waveFinished.Add(time.Second),
	}
	if err := cp.storage.CreateTask(t.Context(), task); err != nil {
		t.Fatal(err)
	}

	if cp.agentHealthy(t.Context(), "web-01", types.Wait{For: types.WaitForConverged}, waveFinished) {
		t.Error("a completed reboot task was read as a green converge")
	}
}

// The wait itself: it returns as soon as the wave is healthy, and fails with the
// hosts named when it does not.
func TestTheGateReturnsWhenTheWaveIsBack(t *testing.T) {

	cp := gatedControlplane(t)
	waveFinished := time.Now()

	wave := []*types.Agent{
		onlineAgent(t, cp, "web-01", waveFinished.Add(time.Second)),
		onlineAgent(t, cp, "web-02", waveFinished.Add(time.Second)),
	}

	if err := cp.awaitWaveHealthy(t.Context(), "job-1", wave, types.Wait{For: types.WaitForOnline, Timeout: "5s"}, waveFinished); err != nil {
		t.Errorf("a healthy wave failed its gate: %v", err)
	}
}

// TestTheGateTimesOutNamingTheHostsThatDidNotComeBack uses two stale hosts,
// neither of which can satisfy the gate however long it waits. Which hosts is
// the next question after "the gate failed", so the message has to answer it.
func TestTheGateTimesOutNamingTheHostsThatDidNotComeBack(t *testing.T) {

	cp := gatedControlplane(t)
	waveFinished := time.Now()

	wave := []*types.Agent{
		onlineAgent(t, cp, "web-01", waveFinished.Add(-time.Minute)),
		onlineAgent(t, cp, "web-02", waveFinished.Add(-time.Minute)),
	}

	err := cp.awaitWaveHealthy(t.Context(), "job-1", wave, types.Wait{For: types.WaitForOnline, Timeout: "1ms"}, waveFinished)
	if err == nil {
		t.Fatal("a wave that never came back passed its gate")
	}
	if !strings.Contains(err.Error(), "web-01") {
		t.Errorf("the failure does not name the hosts: %v", err)
	}
	if !strings.Contains(err.Error(), "2 of 2") {
		t.Errorf("the failure does not say how many: %v", err)
	}
}

// An operator who cancels a run should not have to wait out the gate to see it
// stop.
func TestCancellingAJobEndsTheWait(t *testing.T) {

	cp := gatedControlplane(t)
	waveFinished := time.Now()
	wave := []*types.Agent{onlineAgent(t, cp, "web-01", waveFinished.Add(-time.Minute))}

	cp.cancelJob("job-1")

	err := cp.awaitWaveHealthy(t.Context(), "job-1", wave, types.Wait{For: types.WaitForOnline, Timeout: "1h"}, waveFinished)
	if err == nil || !strings.Contains(err.Error(), "cancelled") {
		t.Errorf("a cancelled job's gate returned %v, want a cancellation", err)
	}
}

// TestTheGateTimeoutFallsBackRatherThanFailing checks an unreadable or
// non-positive bound falls back to the default. The manifest parser refuses one
// at author time, so reaching here means a record written by something else,
// and a patch run is the wrong place to discover it.
func TestTheGateTimeoutFallsBackRatherThanFailing(t *testing.T) {

	if got := gateTimeout(types.Wait{}); got != defaultGateTimeout {
		t.Errorf("no timeout declared = %s, want the default", got)
	}
	if got := gateTimeout(types.Wait{Timeout: "90s"}); got != 90*time.Second {
		t.Errorf("declared timeout = %s", got)
	}
	for _, bad := range []string{"soon", "-5m", "0s"} {
		if got := gateTimeout(types.Wait{Timeout: bad}); got != defaultGateTimeout {
			t.Errorf("timeout %q = %s, want the default", bad, got)
		}
	}
}

// A step with no gate must behave exactly as it did before gates existed.
//
// An empty `for` is not a gate either: it would be a wait with no
// definition of healthy, which can only pass or hang.
func TestAStepWithoutAGateIsUngated(t *testing.T) {

	if _, gated := (types.Step{Name: "restart"}).Gate(); gated {
		t.Error("a step with no wait block reports a gate")
	}
	if _, gated := (types.Step{Name: "restart", Wait: &types.Wait{}}).Gate(); gated {
		t.Error("a wait block with no `for` reports a gate")
	}
	gate, gated := (types.Step{Name: "restart", Wait: &types.Wait{For: types.WaitForConverged}}).Gate()
	if !gated || gate.For != types.WaitForConverged {
		t.Errorf("a declared gate reads as %+v, gated=%v", gate, gated)
	}
}
