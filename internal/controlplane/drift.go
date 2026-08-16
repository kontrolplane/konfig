package controlplane

import (
	"database/sql"
	"errors"
	"hash/fnv"
	"log/slog"
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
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

// driftWorkers bounds how many converges are in flight at once. The dispatch
// itself is cheap (a NATS publish), but the state computation behind it is not,
// and an unbounded sweep of a large fleet is a self-inflicted load spike.
const driftWorkers = 16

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
func (cp *Controlplane) watchDrift() {

	ticker := time.NewTicker(cp.driftInterval)
	defer ticker.Stop()

	for range ticker.C {
		cp.sweep()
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
func (cp *Controlplane) sweep() {

	cp.installConfigCache()
	defer cp.dropConfigCache()

	var sweeps sync.WaitGroup
	sweeps.Add(2)
	go func() { defer sweeps.Done(); cp.driftSweep() }()
	go func() { defer sweeps.Done(); cp.sshDriftSweep() }()
	sweeps.Wait()
}

// driftSweep converges every online agent once, paced across the interval.
func (cp *Controlplane) driftSweep() {

	agents, err := cp.storage.ListAgents()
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

	// The organisation's profiles and values are the same for every agent in this
	// sweep, so they are read once and reused: 1000 agents in one organisation
	// meant 1000 identical profile queries per sweep. The cache is installed by
	// `sweep` above rather than here, so the agent and ssh sweeps share one and
	// neither drops it under the other; it is invalidated by any config write in
	// between (see invalidateConfigCache), so a converge triggered by a git sync
	// mid-sweep cannot be served last week's profiles.

	// Sorted by slot, so the walk below is one pass with a sleep between
	// neighbours rather than a timer per agent.
	sort.Slice(online, func(i, j int) bool {
		return driftSplay(online[i].Id, cp.driftInterval) < driftSplay(online[j].Id, cp.driftInterval)
	})

	work := make(chan *types.Agent)
	var workers sync.WaitGroup
	for i := 0; i < driftWorkers; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for agent := range work {
				// The drift check's whole job is catching out-of-band drift, so it
				// always does the full check pass (never fast, never partial).
				cp.converge(agent.Id, dispatchFull)
			}
		}()
	}

	started := time.Now()
	// Recorded on the way out: a sweep that overruns its interval is the signal
	// that the fleet has outgrown the pacing, and it is invisible in any
	// per-converge number.
	defer func() { cp.metrics.observeSweep(len(online), time.Since(started)) }()

	for _, agent := range online {
		// Wait until this agent's slot. A sweep that overruns its interval (a very
		// large fleet, or a slow database) simply stops sleeping and drains: the
		// next tick finds the work done rather than piling a second sweep on top.
		if wait := driftSplay(agent.Id, cp.driftInterval) - time.Since(started); wait > 0 {
			time.Sleep(wait)
		}
		work <- agent
	}
	close(work)
	workers.Wait()
}

// installConfigCache turns the sweep cache on; dropConfigCache turns it off.
func (cp *Controlplane) installConfigCache() {
	cp.cacheMu.Lock()
	defer cp.cacheMu.Unlock()
	cp.configCache = newConfigCache(cp.authDB)
}

func (cp *Controlplane) dropConfigCache() {
	cp.cacheMu.Lock()
	defer cp.cacheMu.Unlock()
	cp.configCache = nil
}

// invalidateConfigCache drops whatever the current sweep has cached. Called
// whenever an organisation's configuration changes, so a converge that follows a
// git sync reads the configuration the sync just wrote rather than the one the
// sweep read minutes earlier. Cheap and blunt on purpose: config changes rarely,
// sweeps are frequent, and a wrong converge costs far more than a re-query.
func (cp *Controlplane) invalidateConfigCache() {
	cp.cacheMu.Lock()
	defer cp.cacheMu.Unlock()
	if cp.configCache != nil {
		cp.configCache = newConfigCache(cp.authDB)
	}
}

// cachedProfiles returns an organisation's profiles through the sweep cache when
// one is installed, and straight from the database otherwise.
func (cp *Controlplane) cachedProfiles(organisationId uuid.UUID) ([]types.Profile, error) {

	cp.cacheMu.RLock()
	cache := cp.configCache
	cp.cacheMu.RUnlock()

	if cache != nil {
		return cache.listProfiles(organisationId)
	}
	return queries.ListProfiles(cp.authDB, organisationId)
}

// cachedValues is cachedProfiles for values.
func (cp *Controlplane) cachedValues(organisationId uuid.UUID) ([]types.Value, error) {

	cp.cacheMu.RLock()
	cache := cp.configCache
	cp.cacheMu.RUnlock()

	if cache != nil {
		return cache.listValues(organisationId)
	}
	return queries.ListValues(cp.authDB, organisationId)
}

// errNoConfigDatabase is returned when a cache is installed without a database
// to fill it from. It exists so the render path can tell "this organisation
// declares nothing" from "konfig could not find out", which are the same empty
// slice and very different desired states.
var errNoConfigDatabase = errors.New("no configuration database")

// handout returns a caller's copy of a cached slice.
//
// Every reader gets the same underlying config for the length of a sweep, so an
// `append` that fits in spare capacity, or a write through an element, would
// reach every other agent being rendered concurrently. The copy is shallow and
// deliberately so: it costs one small allocation per agent against an HCL parse,
// and it stops the accidents that are easy to write (append, element
// reassignment). It does **not** deep-copy a profile's maps or slices, so the
// contract for a caller stays "treat what the cache hands you as read-only" -
// this narrows the blast radius rather than removing the rule.
func handout[T any](cached []T) []T {
	if cached == nil {
		return nil
	}
	copied := make([]T, len(cached))
	copy(copied, cached)
	return copied
}

// configCache holds one sweep's organisation config, so a fleet of a thousand
// agents in one organisation reads its profiles once rather than a thousand
// times.
type configCache struct {
	db *sql.DB

	mu       sync.Mutex
	profiles map[uuid.UUID][]types.Profile
	values   map[uuid.UUID][]types.Value
}

func newConfigCache(db *sql.DB) *configCache {
	return &configCache{
		db:       db,
		profiles: map[uuid.UUID][]types.Profile{},
		values:   map[uuid.UUID][]types.Value{},
	}
}

// listProfiles returns the organisation's profiles, reading them once per sweep.
func (c *configCache) listProfiles(organisationId uuid.UUID) ([]types.Profile, error) {

	if c == nil || c.db == nil {
		// Not "no profiles": the caller asked a question this cache cannot answer,
		// and returning an empty set would render an empty desired state for every
		// agent in the sweep - a silent unconfigure rather than a visible failure.
		return nil, errNoConfigDatabase
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if cached, ok := c.profiles[organisationId]; ok {
		return handout(cached), nil
	}

	profiles, err := queries.ListProfiles(c.db, organisationId)
	if err != nil {
		return nil, err
	}
	c.profiles[organisationId] = profiles
	return handout(profiles), nil
}

// listValues returns the organisation's values, reading them once per sweep.
func (c *configCache) listValues(organisationId uuid.UUID) ([]types.Value, error) {

	if c == nil || c.db == nil {
		return nil, errNoConfigDatabase
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if cached, ok := c.values[organisationId]; ok {
		return handout(cached), nil
	}

	values, err := queries.ListValues(c.db, organisationId)
	if err != nil {
		return nil, err
	}
	c.values[organisationId] = values
	return handout(values), nil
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

// sshDriftWorkers bounds concurrent ssh converges. Lower than driftWorkers
// because each one holds a TCP connection and a remote process for its whole
// life, rather than being a publish that returns immediately.
const sshDriftWorkers = 4

// sshConvergeReady reports whether an agentless converge can run at all: ssh
// configured (a key and a known_hosts file) and an applier binary to push. Both
// are the same conditions matchingSSHHosts checks before including hosts in an
// operator's run, so an unconfigured deployment sits the sweep out entirely
// rather than filling the log with failures it cannot fix.
func (cp *Controlplane) sshConvergeReady() bool {
	return cp.authDB != nil && cp.sshConfig.Enabled() && cp.applierBinaryPath != ""
}

// sshDriftSweep converges every inventory host once, paced across the interval
// the same way agents are.
func (cp *Controlplane) sshDriftSweep() {

	if !cp.sshConvergeReady() {
		return
	}

	hosts, err := queries.ListAllSSHHosts(cp.authDB)
	if err != nil {
		slog.Error("drift check failed to list ssh hosts", slog.Any("error", err))
		return
	}
	if len(hosts) == 0 {
		return
	}

	// The same deterministic splay agents get, keyed on the same string the task
	// is recorded under, so a host lands in the same slot every sweep and its
	// converges stay evenly spaced.
	slot := func(host types.SSHHost) time.Duration {
		return driftSplay("ssh:"+host.Name, cp.driftInterval)
	}
	sort.Slice(hosts, func(i, j int) bool { return slot(hosts[i]) < slot(hosts[j]) })

	work := make(chan types.SSHHost)
	var workers sync.WaitGroup
	for i := 0; i < sshDriftWorkers; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for host := range work {
				// No job id, matching the agent drift converge: a job per host every
				// five minutes would bury /jobs under the sweep rather than under the
				// runs an operator actually caused.
				cp.convergeSSHHost(host, "", host.OrganisationId)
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
func (cp *Controlplane) convergeOrganisationSSH(org uuid.UUID) {

	if !cp.sshConvergeReady() || org == uuid.Nil {
		return
	}

	hosts, err := queries.ListSSHHosts(cp.authDB, org)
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
				cp.convergeSSHHost(host, "", org)
			}
		}()
	}
	for _, host := range hosts {
		work <- host
	}
	close(work)
	workers.Wait()
}
