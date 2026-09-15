package controlplane

import (
	"context"
	"hash/fnv"
	"log/slog"
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/panics"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/kontrolplane/konfig/pkg/variables"
)

// The drift check, paced.
//
// It used to iterate every online agent on one goroutine with no jitter and no
// concurrency bound, so a fleet's entire converge load landed in one burst every
// five minutes - and each converge re-queried the organisation's profiles and
// values, re-rendered its variables and re-parsed every matching document, so
// 1000 agents with five profiles each meant 5000 HCL parses per sweep to usually
// produce byte-identical state. salt learned this as `splay`.
//
// Two changes, and the order matters: the splay spreads *when* the work happens
// and the cache reduces *how much* of it there is. Either alone leaves the other
// problem.

// defaultDriftWorkers bounds how many converges are in flight at once. The
// dispatch itself is cheap (a NATS publish), but the state computation behind it
// is not, and an unbounded sweep of a large fleet is a self-inflicted load spike.
//
// DRIFT_WORKERS raises it for a fleet whose sweep overruns its interval. That is
// the case raising DRIFT_INTERVAL can only paper over: the interval buys
// throughput by giving up detection latency, this buys it outright. It was an
// unexported constant, so the documented remedy for an overrun was a knob that
// did not exist - and the other half of that remedy, adding a replica, makes the
// problem worse, because the sweep is not coordinated across replicas.
//
// A floor of one, and no ceiling: the converges draw on the same connection pool
// ingest does, so the number an operator wants depends on DATABASE_MAX_CONNS and
// konfig is not in a position to guess it.
const defaultDriftWorkers = 16

// driftWorkerCount is read per sweep rather than cached, which costs one
// environment lookup every five minutes and means the value is never stale.
func driftWorkerCount() int {
	return variables.Int("DRIFT_WORKERS", defaultDriftWorkers, 1)
}

// driftSplay spreads an agent's converge deterministically across the interval:
// the same agent lands in the same slot every sweep, so its converges stay
// evenly spaced rather than jittering around. A hash of the id rather than a
// random offset for exactly that reason - random would re-spread the fleet every
// sweep and make an agent's cadence unpredictable.
func driftSplay(agentId string, interval time.Duration) time.Duration {

	if interval <= 0 {
		return 0
	}
	hash := fnv.New64a()
	hash.Write([]byte(agentId))
	return time.Duration(hash.Sum64() % uint64(interval))
}

// watchDrift re-applies desired state to every online agent, spread across the
// interval rather than all at once.
func (cp *Controlplane) watchDrift(ctx context.Context) {

	ticker := time.NewTicker(cp.config.DriftInterval)
	defer ticker.Stop()

	for {
		select {
		case <-cp.stop:
			return
		case <-ticker.C:
		}

		cp.sweep(ctx)
	}
}

// sweep is one drift interval's work: agents and inventory hosts, converged
// concurrently under one config cache.
//
// Concurrent rather than sequential, because each sweep paces itself across the
// whole interval - running them one after the other would start the second a
// full interval late and halve its cadence. The cache is installed here rather
// than inside either sweep so both read an organisation's profiles once between
// them, and so neither can drop it while the other is still rendering against it.
func (cp *Controlplane) sweep(ctx context.Context) {

	cp.render.BeginSweep(ctx)
	defer cp.render.EndSweep()

	var sweeps sync.WaitGroup
	sweeps.Add(2)
	go func() { defer sweeps.Done(); defer panics.Guard("agent drift sweep"); cp.driftSweep(ctx) }()
	go func() { defer sweeps.Done(); defer panics.Guard("ssh drift sweep"); cp.sshDriftSweep(ctx) }()
	sweeps.Wait()
}

// driftSweep converges every online agent once, paced across the interval.
// An organisation's profiles and values are the same for every agent in the
// sweep, so they are read once and reused: 1000 agents in one organisation
// meant 1000 identical profile queries per sweep. The cache is installed by
// sweep rather than here, so the agent and ssh sweeps share one and neither
// drops it under the other, and it is invalidated by any config write in
// between (see invalidateConfigCache), so a converge triggered by a git sync
// mid-sweep cannot be served last week's profiles.
//
// Agents are sorted by slot, so the walk is one pass with a sleep between
// neighbours rather than a timer per agent, and each waits for its own slot. A
// sweep that overruns its interval - a very large fleet, or a slow database -
// simply stops sleeping and drains, so the next tick finds the work done rather
// than piling a second sweep on top; the overrun is counted on the way out
// (konfig_drift_sweep_overruns_total), since it is the signal that the fleet
// has outgrown the pacing and is invisible in any per-converge number - the
// duration histogram cannot say it, because a sweep filling its interval is the
// design rather than a symptom. The check is always full, never fast
// and never partial, because catching out-of-band drift is its whole job.
func (cp *Controlplane) driftSweep(ctx context.Context) {

	agents, err := cp.storage.ListAgents(ctx)
	if err != nil {
		slog.Error("drift check failed to list agents", slog.Any("error", err))
		return
	}

	online := make([]*types.Agent, 0, len(agents))
	for _, agent := range agents {
		if agent.Status == types.AgentStatusOnline {
			online = append(online, agent)
		}
	}
	if len(online) == 0 {
		return
	}

	// Each agent's slot is computed once and sorted on, rather than hashed inside
	// the comparison - which ran driftSplay twice per comparison, so about 2n
	// log n hashes per sweep for n values that never change.
	type placed struct {
		agent *types.Agent
		slot  time.Duration
	}
	slots := make([]placed, len(online))
	for i, agent := range online {
		slots[i] = placed{agent: agent, slot: driftSplay(agent.Id, cp.config.DriftInterval)}
	}
	sort.Slice(slots, func(i, j int) bool { return slots[i].slot < slots[j].slot })

	work := make(chan *types.Agent)
	var workers sync.WaitGroup
	for i := 0; i < driftWorkerCount(); i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			// Per agent rather than per worker: a panic on one host's converge
			// must not take the worker with it and strand the rest of the sweep
			// on a blocked send.
			for agent := range work {
				func() {
					defer panics.Guard("drift converge for " + agent.Id)
					cp.converge(ctx, agent.Id, dispatchFull)
				}()
			}
		}()
	}

	started := time.Now()
	defer func() { cp.metrics.observeSweep(len(online), time.Since(started), cp.config.DriftInterval) }()

	for _, placed := range slots {
		if wait := placed.slot - time.Since(started); wait > 0 {
			time.Sleep(wait)
		}
		work <- placed.agent
	}
	close(work)
	workers.Wait()
}

// The agentless half of the drift check.
//
// `converge` has run over ssh since phase 8, but only when an operator asked for
// it by name (`konfig run --fact ... converge`). Everything that makes konfig
// worth running unattended - the five-minute drift check, the converge that
// follows a git sync - reached agents only, so an ssh_host was declared by the
// same profiles, targeted by the same selectors and counted in the same jobs, and
// then quietly never converged. A fleet that is part agent and part agentless
// drifted on one half and not the other, and nothing said so: the hosts were
// present everywhere an operator would look.
//
// Two things are different from the agent sweep, and both come from the
// transport rather than from a policy choice. An ssh converge opens a
// connection, gathers facts, possibly copies a binary and runs an applier, where
// an agent converge is a NATS publish - so the concurrency is lower. And an
// unreachable host is a failed task rather than a host that is simply not in the
// sweep, because ssh has no equivalent of the heartbeat that tells the agent
// sweep who is online.

// sshDriftWorkers bounds concurrent ssh converges. Lower than defaultDriftWorkers
// because each one holds a TCP connection and a remote process for its whole
// life, rather than being a publish that returns immediately.
const sshDriftWorkers = 4

// sshConvergeReady reports whether an agentless converge can run at all: ssh
// configured (a key and a known_hosts file) and an applier binary to push. Both
// are the same conditions matchingSSHHosts checks before including hosts in an
// operator's run, so an unconfigured deployment sits the sweep out entirely
// rather than filling the log with failures it cannot fix.
func (cp *Controlplane) sshConvergeReady() bool {
	return cp.authDB != nil && cp.config.SSH.Enabled() && cp.config.ApplierBinaryPath != ""
}

// sshDriftSweep converges every inventory host once, paced across the interval
// the same way agents are.
// Hosts get the same deterministic splay agents do, keyed on the same string
// the task is recorded under, so a host lands in the same slot every sweep and
// its converges stay evenly spaced. There is no job id, matching the agent
// drift converge: a job per host every five minutes would bury /jobs under the
// sweep rather than under the runs an operator actually caused.
func (cp *Controlplane) sshDriftSweep(ctx context.Context) {

	if !cp.sshConvergeReady() {
		return
	}

	hosts, err := queries.ListAllSSHHosts(ctx, cp.authDB)
	if err != nil {
		slog.Error("drift check failed to list ssh hosts", slog.Any("error", err))
		return
	}
	if len(hosts) == 0 {
		return
	}

	slot := func(host types.SSHHost) time.Duration {
		return driftSplay("ssh:"+host.Name, cp.config.DriftInterval)
	}
	sort.Slice(hosts, func(i, j int) bool { return slot(hosts[i]) < slot(hosts[j]) })

	work := make(chan types.SSHHost)
	var workers sync.WaitGroup
	for i := 0; i < sshDriftWorkers; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for host := range work {
				func() {
					defer panics.Guard("ssh drift converge for " + host.Name)
					cp.ssh.Converge(ctx, host, "", host.OrganisationId)
				}()
			}
		}()
	}

	started := time.Now()
	for _, host := range hosts {
		if wait := slot(host) - time.Since(started); wait > 0 {
			time.Sleep(wait)
		}
		work <- host
	}
	close(work)
	workers.Wait()
}

// convergeOrganisationSSH converges an organisation's inventory hosts after a git
// sync changed something.
//
// Unlike the agent path this cannot be partial: partial dispatch diffs against
// the last state konfig sent an agent, and an ssh converge pushes a whole
// rendered state to a host that keeps no such record. So a sync converges every
// host in the organisation. That is the honest cost of agentless, and it is why
// the applier's own check-then-apply matters: the connection is the expensive
// part, and a host already in its desired state reports unchanged and writes
// nothing.
func (cp *Controlplane) convergeOrganisationSSH(ctx context.Context, org uuid.UUID) {

	if !cp.sshConvergeReady() || org == uuid.Nil {
		return
	}

	hosts, err := queries.ListSSHHosts(ctx, cp.authDB, org)
	if err != nil {
		slog.Error("listing ssh hosts for converge on sync failed", slog.Any("error", err))
		return
	}
	if len(hosts) == 0 {
		return
	}

	work := make(chan types.SSHHost)
	var workers sync.WaitGroup
	for i := 0; i < sshDriftWorkers; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for host := range work {
				func() {
					defer panics.Guard("ssh converge for " + host.Name)
					cp.ssh.Converge(ctx, host, "", org)
				}()
			}
		}()
	}
	for _, host := range hosts {
		work <- host
	}
	close(work)
	workers.Wait()
}
