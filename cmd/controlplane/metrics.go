package main

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Controlplane metrics, in the Prometheus text exposition format.
//
// No client library: the format is a few lines of text, and a dependency for
// that is not worth it. The endpoint is public (a scraper has no session), like
// /health, and reports deployment-wide numbers only - never per-organisation
// data, since anyone can read it.
//
// It used to serve `konfig_up 1`, hardcoded, and a gauge of agents by status,
// which made the process that runs a root shell across a fleet the least
// observable component in its own stack. What is here now is chosen to answer
// one question - "is konfig healthy" - rather than to be exhaustive: converge
// outcomes and duration, task timeouts, the bus connection, the git sync's age
// and errors, and build info.

// convergeMetrics accumulates what the fleet's converges did, updated as results
// arrive rather than computed per scrape: a scrape must not walk the task table.
type convergeMetrics struct {
	mu sync.Mutex

	// Outcomes across every converge since start, by verdict. Counters, so a
	// scraper takes the rate.
	resources map[types.Verdict]uint64
	// Converges that failed as a whole, and that completed.
	failed    uint64
	completed uint64
	// Durations as a histogram, because the average converge time of a fleet
	// where one host is pathological says nothing useful.
	buckets  []float64
	counts   []uint64
	sum      float64
	observed uint64

	// Tasks the timeout sweep gave up on: an agent that stopped answering
	// mid-task, which is invisible in an outcome count.
	timedOut uint64
}

// convergeBuckets are seconds, spread over what a converge actually takes: a
// no-op is ~20µs of agent time but a second of round trip, and a package install
// is minutes. The top bucket is deliberately past the 5-minute task timeout, so
// the histogram shows work that was killed rather than hiding it in +Inf.
var convergeBuckets = []float64{0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 300, 600}

func newConvergeMetrics() *convergeMetrics {
	return &convergeMetrics{
		resources: map[types.Verdict]uint64{},
		buckets:   convergeBuckets,
		counts:    make([]uint64, len(convergeBuckets)),
	}
}

// observeConverge records one finished converge.
func (m *convergeMetrics) observeConverge(report *types.StateReport, failed bool, duration time.Duration) {

	m.mu.Lock()
	defer m.mu.Unlock()

	if failed {
		m.failed++
	} else {
		m.completed++
	}

	seconds := duration.Seconds()
	m.sum += seconds
	m.observed++
	for i, bound := range m.buckets {
		if seconds <= bound {
			m.counts[i]++
		}
	}

	if report == nil {
		return
	}
	m.resources[types.VerdictChanged] += uint64(report.Changed)
	m.resources[types.VerdictUnchanged] += uint64(report.Unchanged)
	m.resources[types.VerdictFailed] += uint64(report.Failed)
	m.resources[types.VerdictSkipped] += uint64(report.Skipped)
}

// observeTimeout records a task the sweep failed for never answering.
func (m *convergeMetrics) observeTimeout(n int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.timedOut += uint64(n)
}

// write renders the accumulated numbers.
func (m *convergeMetrics) write(out *strings.Builder) {

	m.mu.Lock()
	defer m.mu.Unlock()

	metric(out, "konfig_converge_resources_total", "counter",
		"Resources converged since start, by outcome.")
	// Sorted, so a diff of two scrapes is a diff of values rather than of order.
	verdicts := []types.Verdict{types.VerdictChanged, types.VerdictFailed, types.VerdictSkipped, types.VerdictUnchanged}
	for _, verdict := range verdicts {
		fmt.Fprintf(out, "konfig_converge_resources_total{outcome=%q} %d\n", verdict, m.resources[verdict])
	}

	metric(out, "konfig_converges_total", "counter", "Converges since start, by result.")
	fmt.Fprintf(out, "konfig_converges_total{result=\"completed\"} %d\n", m.completed)
	fmt.Fprintf(out, "konfig_converges_total{result=\"failed\"} %d\n", m.failed)

	metric(out, "konfig_task_timeouts_total", "counter",
		"Tasks failed by the timeout sweep for never returning a result.")
	fmt.Fprintf(out, "konfig_task_timeouts_total %d\n", m.timedOut)

	metric(out, "konfig_converge_duration_seconds", "histogram",
		"Converge round-trip duration, dispatch to result.")
	cumulative := uint64(0)
	for i, bound := range m.buckets {
		cumulative = m.counts[i]
		fmt.Fprintf(out, "konfig_converge_duration_seconds_bucket{le=\"%g\"} %d\n", bound, cumulative)
	}
	fmt.Fprintf(out, "konfig_converge_duration_seconds_bucket{le=\"+Inf\"} %d\n", m.observed)
	fmt.Fprintf(out, "konfig_converge_duration_seconds_sum %g\n", m.sum)
	fmt.Fprintf(out, "konfig_converge_duration_seconds_count %d\n", m.observed)
}

// metric writes a HELP/TYPE preamble.
func metric(out *strings.Builder, name, kind, help string) {
	fmt.Fprintf(out, "# HELP %s %s\n", name, help)
	fmt.Fprintf(out, "# TYPE %s %s\n", name, kind)
}

func (cp *Controlplane) metricsHandler(w http.ResponseWriter, r *http.Request) {

	out := &strings.Builder{}

	metric(out, "konfig_up", "gauge", "1 when the controlplane is serving.")
	fmt.Fprintln(out, "konfig_up 1")

	// Build info as the conventional info-gauge: always 1, carrying the labels.
	// A fleet mid-rollout is deliberately running two versions, and a metric that
	// cannot say which one it came from cannot be compared across the rollout.
	build := currentVersion()
	metric(out, "konfig_build_info", "gauge", "Build information; always 1.")
	fmt.Fprintf(out, "konfig_build_info{version=%q,commit=%q,go=%q} 1\n", build.Version, build.Commit, build.Go)

	byStatus := map[string]int{"online": 0, "offline": 0, "unreachable": 0}
	if agents, err := cp.storage.ListAgents(); err == nil {
		for _, agent := range agents {
			byStatus[string(agent.Status)]++
		}
	}
	metric(out, "konfig_agents", "gauge", "Number of enrolled agents by status.")
	statuses := make([]string, 0, len(byStatus))
	for status := range byStatus {
		statuses = append(statuses, status)
	}
	sort.Strings(statuses)
	for _, status := range statuses {
		fmt.Fprintf(out, "konfig_agents{status=%q} %d\n", status, byStatus[status])
	}

	cp.metrics.write(out)

	// The bus. An agent whose connection keeps dropping looks exactly like a
	// quiet fleet from every other number here.
	connected, reconnects := cp.messageBus.Stats()
	metric(out, "konfig_nats_connected", "gauge", "1 when the controlplane's NATS connection is up.")
	fmt.Fprintf(out, "konfig_nats_connected %d\n", boolGauge(connected))
	metric(out, "konfig_nats_reconnects_total", "counter", "NATS reconnections since start.")
	fmt.Fprintf(out, "konfig_nats_reconnects_total %d\n", reconnects)

	// The database, which is the other thing whose exhaustion is invisible until
	// requests start queueing.
	if cp.authDB != nil {
		stats := cp.authDB.Stats()
		metric(out, "konfig_db_connections", "gauge", "Database connections by state.")
		fmt.Fprintf(out, "konfig_db_connections{state=\"in_use\"} %d\n", stats.InUse)
		fmt.Fprintf(out, "konfig_db_connections{state=\"idle\"} %d\n", stats.Idle)
		metric(out, "konfig_db_wait_total", "counter", "Times a query waited for a free connection.")
		fmt.Fprintf(out, "konfig_db_wait_total %d\n", stats.WaitCount)

		// Git sync age and errors: the columns already exist, and a source that
		// stopped syncing is a fleet quietly running last week's configuration.
		cp.writeGitSourceMetrics(out)
	}

	w.Header().Set("Content-Type", "text/plain; version=0.0.4")
	w.Write([]byte(out.String()))
}

// writeGitSourceMetrics reports how long ago each organisation last synced and
// how many sources are currently failing. Counts and ages only: no repo url and
// no organisation label, since the endpoint is public.
func (cp *Controlplane) writeGitSourceMetrics(out *strings.Builder) {

	sources, err := queries.ListGitSources(cp.authDB)
	if err != nil {
		return
	}

	failing := 0
	oldest := 0.0
	for _, source := range sources {
		if source.LastError != "" {
			failing++
		}
		if source.LastSyncedAt != nil {
			if age := time.Since(*source.LastSyncedAt).Seconds(); age > oldest {
				oldest = age
			}
		}
	}

	metric(out, "konfig_git_sources", "gauge", "Configured git sources.")
	fmt.Fprintf(out, "konfig_git_sources %d\n", len(sources))
	metric(out, "konfig_git_sources_failing", "gauge", "Git sources whose last sync failed.")
	fmt.Fprintf(out, "konfig_git_sources_failing %d\n", failing)
	metric(out, "konfig_git_sync_age_seconds", "gauge",
		"Age of the oldest successful git sync across organisations.")
	fmt.Fprintf(out, "konfig_git_sync_age_seconds %g\n", oldest)
}

func boolGauge(value bool) int {
	if value {
		return 1
	}
	return 0
}
