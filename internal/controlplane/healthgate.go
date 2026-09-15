package controlplane

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The health gate: waiting for a wave of hosts to be well again before touching
// the next one.
//
// This is the piece coordinated patching needs and a per-host patch tool
// structurally cannot have. `batch = "25%"` already stops a fleet doing something
// all at once, but **a batch that returned is not a batch that is healthy**: a
// wave told to reboot answers its task and then goes away, and dispatching the
// next wave on the strength of that answer is precisely how every replica of a
// service ends up down in the same minute. The complaint about
// unattended-upgrades is that it patches hosts rather than fleets, and the
// difference is exactly this wait.
//
// It is built from two things the controlplane already sees: an agent's liveness,
// which it tracks to mark hosts offline, and a converge result, which it stores
// per task. Nothing new observes anything.

// defaultGateTimeout bounds a wait a step did not bound itself.
//
// Fifteen minutes: a host that is coming back from a reboot is back inside two,
// and one that has taken fifteen is not coming back on its own. Long enough not
// to fail a slow boot, short enough that a patch window does not silently become
// an outage nobody is watching.
const defaultGateTimeout = 15 * time.Minute

// gatePollInterval is how often the wave is re-read. Seconds rather than the
// hundreds of milliseconds the job stream polls at, because this waits minutes
// and the thing it waits for moves on the heartbeat's own timescale.
const gatePollInterval = 5 * time.Second

// awaitWaveHealthy blocks until every agent in the wave is healthy by the gate's
// definition, the deadline passes, or the job is cancelled.
//
// `since` is when the wave's work finished, and it is what makes the gate mean
// anything: "the agent is online" is true of a host that has not rebooted yet, so
// the gate asks for a heartbeat *after* the wave - and for `converged`, a converge
// that completed after it. Without that, a reboot step would pass its own gate
// instantly, in the window between the task returning and the machine going down.
// Cancellation is honoured here as much as between waves: an operator who stops
// a run should not have to wait out the gate to see it stop. Hosts that did not
// come back are named, up to a readable number of them, because "three hosts did
// not come back" is the sentence an operator needs and which three is the next
// one. The wait is capped at what is left, so a gate given three seconds does
// not overshoot to five: the deadline an author wrote is the deadline they get.
func (cp *Controlplane) awaitWaveHealthy(ctx context.Context, jobId string, wave []*types.Agent, gate types.Wait, since time.Time) error {

	timeout := gateTimeout(gate)
	deadline := time.Now().Add(timeout)

	slog.Info("waiting for a wave to come back",
		slog.String("job_id", jobId), slog.Int("hosts", len(wave)),
		slog.String("for", gate.For), slog.Duration("timeout", timeout))

	// Only the hosts still outstanding are re-checked.
	//
	// Every poll used to walk the whole wave and ask the database about every
	// host in it - an agent read plus, for a converge gate, a twenty-row task
	// listing - including the hosts that had already come back. A 250-host wave
	// polled every five seconds for up to fifteen minutes is on the order of
	// ninety thousand queries to answer a question that shrinks with every pass.
	//
	// Latching healthy is also the more correct reading of the gate: it asks
	// whether the wave came back, and a host that came back green and then blipped
	// half a minute later has answered it. Re-checking would let an unrelated
	// wobble fail a rollout that had already succeeded.
	pending := wave

	for {
		unhealthy := cp.unhealthyInWave(ctx, pending, gate, since)
		if len(unhealthy) == 0 {
			slog.Info("the wave is healthy", slog.String("job_id", jobId), slog.Int("hosts", len(wave)))
			return nil
		}

		if cp.jobCancelled(jobId) {
			return fmt.Errorf("cancelled while waiting for %d host(s) to become %s", len(unhealthy), gate.For)
		}

		if time.Now().After(deadline) {
			return fmt.Errorf("%d of %d host(s) did not become %s within %s: %s",
				len(unhealthy), len(wave), gate.For, timeout, nameSome(unhealthy, 5))
		}

		outstanding := make([]*types.Agent, 0, len(unhealthy))
		for _, agent := range pending {
			for _, id := range unhealthy {
				if agent.Id == id {
					outstanding = append(outstanding, agent)
					break
				}
			}
		}
		pending = outstanding

		time.Sleep(min(gatePollInterval, time.Until(deadline)))
	}
}

// gateTimeout resolves a step's own bound, or the default.
//
// An unreadable duration falls back rather than failing the run: the manifest
// parser refuses one at author time (see config.toWait), so reaching here means a
// record written by something else, and a patch run is the wrong place to
// discover it.
func gateTimeout(gate types.Wait) time.Duration {

	if gate.Timeout == "" {
		return defaultGateTimeout
	}
	timeout, err := time.ParseDuration(gate.Timeout)
	if err != nil || timeout <= 0 {
		slog.Warn("unreadable wait timeout; using the default",
			slog.String("timeout", gate.Timeout), slog.Duration("default", defaultGateTimeout))
		return defaultGateTimeout
	}
	return timeout
}

// unhealthyInWave returns the agents in the wave that are not yet healthy.
func (cp *Controlplane) unhealthyInWave(ctx context.Context, wave []*types.Agent, gate types.Wait, since time.Time) []string {

	unhealthy := []string{}

	for _, agent := range wave {
		if !cp.agentHealthy(ctx, agent.Id, gate, since) {
			unhealthy = append(unhealthy, agent.Id)
		}
	}

	return unhealthy
}

// agentHealthy reports whether one host has come back by the gate's definition.
//
// An agent the controlplane can no longer find is unhealthy rather than absent:
// a host deregistered mid-run is not a host that came back, and treating a
// missing record as "fine" would let a gate pass on a fleet that shrank.
// Healthy means online and heard from since the wave: the second half is what a
// host about to reboot fails, which is the whole point of the gate.
func (cp *Controlplane) agentHealthy(ctx context.Context, agentId string, gate types.Wait, since time.Time) bool {

	agent, err := cp.storage.GetAgent(ctx, agentId)
	if err != nil {
		return false
	}

	if agent.Status != types.AgentStatusOnline || agent.LastSeen.Before(since) {
		return false
	}

	if gate.For != types.WaitForConverged {
		return true
	}

	return cp.convergedGreenSince(ctx, agentId, since)
}

// convergedGreenSince reports whether the agent's most recent converge finished
// after the wave and finished clean.
//
// "Clean" is the report's own count of failures rather than the task's status
// alone, because a converge where nine resources changed and one failed is stored
// with both a result and an error - and a host whose configuration half-applied
// after a reboot is exactly the host the next wave must not be dispatched behind.
// A completed converge with no failed resource is green, and the report is
// consulted because `completed` is the task's verdict on the round trip rather
// than on the resources. A failed converge is not a host to move past and will
// not become green by waiting, so it is reported now rather than at the timeout;
// pending or running is still in flight, and so not yet an answer.
func (cp *Controlplane) convergedGreenSince(ctx context.Context, agentId string, since time.Time) bool {

	tasks, _, err := cp.storage.ListTasksByAgent(ctx, agentId, 20, 0)
	if err != nil {
		return false
	}

	for _, task := range tasks {
		if task.TaskType != "state" || task.CreatedAt.Before(since) {
			continue
		}
		switch task.Status {
		case types.TaskStatusCompleted:
			return !convergeReportFailed(task)
		case types.TaskStatusFailed:
			return false
		}
		return false
	}

	return false
}

// convergeReportFailed reads a converge's structured report for a failed
// resource. A report that cannot be decoded is not treated as a failure: the
// task's own status already said it completed, and refusing a host over an
// unreadable report would fail a gate for a reason that has nothing to do with
// the host's health.
func convergeReportFailed(task *types.Task) bool {

	if len(task.Report) == 0 {
		return false
	}

	var report types.StateReport
	if err := json.Unmarshal(task.Report, &report); err != nil {
		return false
	}
	return report.AnyFailed()
}

// nameSome lists up to limit ids, saying how many it left out.
func nameSome(ids []string, limit int) string {

	if len(ids) <= limit {
		return strings.Join(ids, ", ")
	}
	return fmt.Sprintf("%s and %d more", strings.Join(ids[:limit], ", "), len(ids)-limit)
}

// readyHandler answers whether this controlplane can do its job right now.
//
// Plain text and a status code, because the consumer is a kubelet or a load
// balancer rather than a person: the body names what is wrong for whoever reads
// the probe's output afterwards, and the code is what actually decides.
func (cp *Controlplane) readyHandler(w http.ResponseWriter, r *http.Request) {

	problems := []string{}

	if cp.messageBus != nil {
		if connected, _ := cp.messageBus.Stats(); !connected {
			problems = append(problems, "message bus disconnected")
		}
	}

	// authDB is nil in the no-database mode, which is a supported deployment
	// rather than a fault - so it is only checked when there is one.
	if cp.authDB != nil {
		ctx, cancel := context.WithTimeout(r.Context(), readinessProbeTimeout)
		defer cancel()
		if err := cp.authDB.PingContext(ctx); err != nil {
			problems = append(problems, "database unreachable")
		}
	}

	if len(problems) > 0 {
		http.Error(w, strings.Join(problems, "; "), http.StatusServiceUnavailable)
		return
	}

	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ready\n"))
}

// readinessProbeTimeout bounds the database check. Short, because a probe that
// hangs is a probe that fails: an orchestrator reading no answer treats the
// instance as unready anyway, and a slow answer only delays that.
const readinessProbeTimeout = 2 * time.Second
