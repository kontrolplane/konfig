package controlplane

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/internal/version"
	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Controlplane metrics, in the Prometheus text exposition format.
//
// No client library: the format is a few lines of text, and a dependency for
// that is not worth it. The endpoint is public (a scraper has no session), like
// /health, so it reports deployment-wide numbers only - never an organisation
// id, a repo url, an agent id or a resource name.
//
// The set is chosen to cover the four things this process actually does, because
// a gap in any one of them is a class of outage nobody can see:
//
//   - it serves an HTTP API (requests, latency, status)
//   - it authorises and talks to agents over NATS (auth outcomes, dispatch,
//     converge outcomes and duration, timeouts)
//   - it runs background sweeps (drift, and how long one takes)
//   - it reconciles configuration from git (sync outcomes and staleness)
//
// Everything is accumulated as it happens rather than computed per scrape. A
// scrape must be cheap and must not walk a table, or the monitoring becomes a
// load source on the thing it is monitoring.

// ---------------------------------------------------------------------------
// primitives

// histogram is a Prometheus histogram: cumulative bucket counts, a sum and a
// count. Shared so converge duration and request duration cannot drift apart in
// how they are recorded or rendered.
type histogram struct {
	buckets []float64
	// counts[i] is the number of observations <= buckets[i], so the series is
	// already cumulative and monotonic by construction rather than by a summing
	// loop at write time that has to be got right twice.
	counts   []uint64
	sum      float64
	observed uint64
}

func newHistogram(buckets []float64) *histogram {
	return &histogram{buckets: buckets, counts: make([]uint64, len(buckets))}
}

func (h *histogram) observe(seconds float64) {
	h.sum += seconds
	h.observed++
	for i, bound := range h.buckets {
		if seconds <= bound {
			h.counts[i]++
		}
	}
}

// write renders the histogram under a name, with an optional label set already
// formatted as `key="value",key="value"`.
func (h *histogram) write(out *strings.Builder, name, labels string) {
	for i, bound := range h.buckets {
		fmt.Fprintf(out, "%s_bucket{%s} %d\n", name, joinLabels(labels, fmt.Sprintf("le=%q", trimFloat(bound))), h.counts[i])
	}
	fmt.Fprintf(out, "%s_bucket{%s} %d\n", name, joinLabels(labels, `le="+Inf"`), h.observed)
	if labels == "" {
		fmt.Fprintf(out, "%s_sum %g\n", name, h.sum)
		fmt.Fprintf(out, "%s_count %d\n", name, h.observed)
		return
	}
	fmt.Fprintf(out, "%s_sum{%s} %g\n", name, labels, h.sum)
	fmt.Fprintf(out, "%s_count{%s} %d\n", name, labels, h.observed)
}

// counters is a labelled counter: one uint64 per label set, rendered sorted so
// two scrapes diff by value rather than by map order.
type counters struct {
	values map[string]uint64
}

func newCounters() *counters { return &counters{values: map[string]uint64{}} }

func (c *counters) add(labels string, n uint64) { c.values[labels] += n }

func (c *counters) inc(labels string) { c.values[labels]++ }

func (c *counters) write(out *strings.Builder, name string) {
	keys := make([]string, 0, len(c.values))
	for key := range c.values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		fmt.Fprintf(out, "%s{%s} %d\n", name, key, c.values[key])
	}
}

// seed registers a label set at zero, so a counter that has not fired yet is
// still present in a scrape. Without this an alert on `rate(...refused...)` has
// no series to evaluate until the first refusal, which is exactly the moment it
// is needed - and a dashboard shows "no data" rather than a healthy zero.
func (c *counters) seed(labels ...string) {
	for _, label := range labels {
		if _, ok := c.values[label]; !ok {
			c.values[label] = 0
		}
	}
}

func joinLabels(existing, extra string) string {
	if existing == "" {
		return extra
	}
	return existing + "," + extra
}

// trimFloat renders a bucket bound the way Prometheus expects: `0.5`, `1`, `300`
// rather than Go's default float formatting.
func trimFloat(value float64) string {
	return strconv.FormatFloat(value, 'g', -1, 64)
}

// metric writes a HELP/TYPE preamble.
func metric(out *strings.Builder, name, kind, help string) {
	fmt.Fprintf(out, "# HELP %s %s\n", name, help)
	fmt.Fprintf(out, "# TYPE %s %s\n", name, kind)
}

func boolGauge(value bool) int {
	if value {
		return 1
	}
	return 0
}

// ---------------------------------------------------------------------------
// the accumulator

// convergeBuckets are seconds, spread over what a converge actually takes: a
// no-op is ~20µs of agent time but a second of round trip, and a package install
// is minutes. The top bucket is deliberately past the 5-minute task timeout, so
// the histogram shows work that was killed rather than hiding it in +Inf.
var convergeBuckets = []float64{0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 300, 600}

// resourceBuckets are seconds for one resource check, which is a different scale
// from a whole converge. Measured against a live fleet: file, sysctl, user and
// group check in under a millisecond, package and service in single-digit
// milliseconds, and an install or an index refresh in tens of seconds. The low
// end has to be fine enough to show that a file check costs nothing, since that
// is what makes an expensive kind stand out beside it.
var resourceBuckets = []float64{0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 30, 120}

// requestBuckets are seconds for an HTTP API call. Tighter and lower than a
// converge's: these are database reads and NATS publishes, and anything past a
// couple of seconds is already a problem worth seeing separately.
var requestBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

// sweepBuckets are seconds for a whole drift sweep, which is paced to take most
// of the drift interval by design. The top bucket is well past a five-minute
// interval so a sweep that overruns is visible rather than lost in +Inf.
var sweepBuckets = []float64{1, 10, 30, 60, 120, 300, 600, 1800}

// metrics accumulates everything the exposition needs. One mutex: every update
// is a handful of integer adds, and the contention of a shared lock is nothing
// against a per-field lock's chance of being taken in the wrong order.
type metrics struct {
	// agentCount caches the fleet's status counts for a scrape or two. See
	// agentCounts for why this one is read rather than accumulated.
	agentCountMu sync.Mutex
	agentCount   map[string]int
	agentCountAt time.Time

	mu sync.Mutex

	// converge outcomes, by verdict, across every converge since start.
	resources map[types.Verdict]uint64
	// converges that completed and that failed as a whole.
	convergesCompleted uint64
	convergesFailed    uint64
	convergeDuration   *histogram
	// resourceDuration is per resource kind, built from the per-resource timings
	// every converge report already carries. The report has them; nothing read
	// them, so "which kind makes a converge slow" was unanswerable from the
	// metrics even though the data arrived on every result.
	resourceDuration map[string]*histogram
	// tasks the timeout sweep gave up on: an agent that stopped answering
	// mid-task, which no outcome count can show.
	timedOut uint64

	// HTTP, by method/route/status and by duration.
	requests        *counters
	requestDuration *histogram
	inFlight        int64

	// Agent authorisation over NATS. Not covered by the HTTP status counts
	// above, because an agent never speaks HTTP: a refusal here is a credential
	// that did not match an enrolled identity, which is what an impersonation
	// attempt looks like from the controlplane.
	agentAuth  *counters
	enrolments *counters
	// Hosts that enrolled with a keypair another agent already holds - a fleet
	// cloned from an image that captured the identity directory. Its own counter
	// because it is not an enrolment *outcome*: the enrolment succeeded, and the
	// weakness it created is invisible in every other number here.
	sharedKeys uint64

	// Work dispatched to the fleet.
	tasksDispatched *counters
	dispatchFailed  uint64
	jobs            *counters
	jobTargets      *counters

	// Background sweeps and git.
	sweepDuration *histogram
	sweepAgents   uint64
	sweeps        uint64
	sweepOverruns uint64
	sweepInterval time.Duration
	gitSyncs      *counters

	// The autonomous loop had no numbers at all. Events emitted, events dropped
	// when the publish queue overflows, and reactors fired by outcome are the
	// three that answer "is the fleet acting on its own, and is it acting too
	// much" - which, before these, could only be answered by reading the jobs
	// table by hand. Every failure mode of that loop, from a flapping beacon to a
	// stalled webhook sink, was invisible until somebody went looking.
	events        *counters
	eventsDropped uint64
	reactorFires  *counters
}

// newMetrics builds the accumulators. The security-relevant outcomes are seeded
// so an alert has a series to read from the first scrape rather than from the
// first time something goes wrong (see counters.seed).
func newMetrics() *metrics {
	m := &metrics{
		resources:        map[types.Verdict]uint64{},
		convergeDuration: newHistogram(convergeBuckets),
		resourceDuration: map[string]*histogram{},
		requests:         newCounters(),
		requestDuration:  newHistogram(requestBuckets),
		agentAuth:        newCounters(),
		enrolments:       newCounters(),
		tasksDispatched:  newCounters(),
		jobs:             newCounters(),
		jobTargets:       newCounters(),
		sweepDuration:    newHistogram(sweepBuckets),
		gitSyncs:         newCounters(),
		events:           newCounters(),
		reactorFires:     newCounters(),
	}

	// Seeded so an alert can fire on a rate going to zero as well as on one
	// rising: a reactor that stops firing is as interesting as one that fires too
	// much, and a series that does not exist yet cannot be alerted on.
	m.reactorFires.seed(`outcome="fired"`, `outcome="cooldown"`, `outcome="failed"`)
	m.agentAuth.seed(`result="accepted"`, `result="refused"`)
	m.enrolments.seed(`result="enrolled"`, `result="pending"`, `result="refused"`)
	m.gitSyncs.seed(`result="success"`, `result="failure"`)
	return m
}

// observeConverge records one finished converge.
func (m *metrics) observeConverge(report *types.StateReport, failed bool, duration time.Duration) {

	m.mu.Lock()
	defer m.mu.Unlock()

	if failed {
		m.convergesFailed++
	} else {
		m.convergesCompleted++
	}
	m.convergeDuration.observe(duration.Seconds())

	if report == nil {
		return
	}
	m.resources[types.VerdictChanged] += uint64(report.Changed)
	m.resources[types.VerdictUnchanged] += uint64(report.Unchanged)
	m.resources[types.VerdictFailed] += uint64(report.Failed)
	m.resources[types.VerdictSkipped] += uint64(report.Skipped)

	// Per-resource timings, keyed by kind.
	//
	// The kind is the id's prefix, collapsed through a closed set: a resource id
	// is operator-authored and carries a name, so labelling by the id itself
	// would put tenant data on an unauthenticated endpoint and make its
	// cardinality grow with the fleet's configuration. The kind is sixteen
	// values and does not grow.
	for _, result := range report.Results {
		kind := knownResourceKind(result.Id)
		bucket, ok := m.resourceDuration[kind]
		if !ok {
			bucket = newHistogram(resourceBuckets)
			m.resourceDuration[kind] = bucket
		}
		bucket.observe(float64(result.DurationMs) / 1000)
	}
}

// knownResourceKind collapses a resource id to its kind, bounding the label.
//
// types.Kinds is the registry every kind registers into, so this stays correct
// as kinds are added rather than being a second list to forget.
func knownResourceKind(id string) string {

	prefix, _, found := strings.Cut(id, ".")
	if !found {
		return "other"
	}
	for _, kind := range types.Kinds {
		if kind.Name == prefix {
			return prefix
		}
	}
	return "other"
}

// observeTimeout records tasks the sweep failed for never answering.
func (m *metrics) observeTimeout(n int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.timedOut += uint64(n)
}

// observeRequest records one served HTTP request. The route is the mux template
// ("/agents/{id}"), never the path: labelling by path would mint a new time
// series per agent id and make the scrape grow with the fleet.
func (m *metrics) observeRequest(method, route string, status int, duration time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.requests.inc(fmt.Sprintf("method=%q,route=%q,status=%q", knownMethod(method), route, strconv.Itoa(status)))
	m.requestDuration.observe(duration.Seconds())
}

func (m *metrics) requestStarted() {
	m.mu.Lock()
	m.inFlight++
	m.mu.Unlock()
}

func (m *metrics) requestFinished() {
	m.mu.Lock()
	m.inFlight--
	m.mu.Unlock()
}

// observeAgentAuth records an agent authorisation decision made over NATS.
func (m *metrics) observeAgentAuth(accepted bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if accepted {
		m.agentAuth.inc(`result="accepted"`)
		return
	}
	m.agentAuth.inc(`result="refused"`)
}

// observeSharedKey records a host that enrolled with a public key another agent
// already holds.
func (m *metrics) observeSharedKey() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sharedKeys++
}

// observeEnrolment records the outcome of one enrolment request.
func (m *metrics) observeEnrolment(result string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.enrolments.inc(fmt.Sprintf("result=%q", result))
}

// observeDispatch records one task published to an agent, or a publish that
// failed. A dispatch failure is invisible in converge outcomes: the converge
// never happened, so it never reports anything at all.
func (m *metrics) observeDispatch(taskType string, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		m.dispatchFailed++
		return
	}
	m.tasksDispatched.inc(fmt.Sprintf("type=%q", knownTaskType(taskType)))
}

// observeJob records one fan-out and how many agents it targeted. Both, because
// they answer different questions: the count says how often the fleet is being
// driven, and the targets say how much of it each decision moved - one reactor
// firing against 400 hosts and 400 firing against one look identical otherwise.
func (m *metrics) observeJob(function string, targets int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	labels := fmt.Sprintf("function=%q", function)
	m.jobs.inc(labels)
	m.jobTargets.add(labels, uint64(targets))
}

// observeSweep records one completed drift sweep.
// observeSweep records one drift sweep, including whether it overran.
//
// The overrun is a separate signal from the duration, and the duration cannot
// substitute for it: the sweep paces itself across the whole interval by
// design, so a long sweep is the normal case and a histogram of durations
// cannot say whether one stopped sleeping and drained. That is the number which
// says the fleet has outgrown the pacing. The interval is published beside it so
// an alert need not hardcode a value the deployment can change.
func (m *metrics) observeSweep(agents int, duration, interval time.Duration) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sweeps++
	m.sweepAgents = uint64(agents)
	m.sweepDuration.observe(duration.Seconds())
	m.sweepInterval = interval
	if interval > 0 && duration > interval {
		m.sweepOverruns++
	}
}

// observeGitSync records the outcome of one sync attempt.
func (m *metrics) observeGitSync(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		m.gitSyncs.inc(`result="failure"`)
		return
	}
	m.gitSyncs.inc(`result="success"`)
}

// write renders the accumulated numbers.
// The order is fixed, so a diff of two scrapes is a diff of values rather than
// of order.
func (m *metrics) write(out *strings.Builder) {

	m.mu.Lock()
	defer m.mu.Unlock()

	metric(out, "konfig_http_requests_total", "counter", "HTTP requests served, by method, route template and status.")
	m.requests.write(out, "konfig_http_requests_total")

	metric(out, "konfig_http_request_duration_seconds", "histogram", "HTTP request duration.")
	m.requestDuration.write(out, "konfig_http_request_duration_seconds", "")

	metric(out, "konfig_http_requests_in_flight", "gauge", "HTTP requests currently being served.")
	fmt.Fprintf(out, "konfig_http_requests_in_flight %d\n", m.inFlight)

	metric(out, "konfig_agent_auth_total", "counter",
		"Agent authorisation decisions over NATS. A refusal is a credential that did not match an enrolled identity.")
	m.agentAuth.write(out, "konfig_agent_auth_total")

	metric(out, "konfig_enrolments_total", "counter", "Agent enrolment requests, by outcome.")
	m.enrolments.write(out, "konfig_enrolments_total")

	metric(out, "konfig_agent_shared_keys_total", "counter",
		"Agents that enrolled with a keypair another agent already holds, which defeats per-agent revocation.")
	fmt.Fprintf(out, "konfig_agent_shared_keys_total %d\n", m.sharedKeys)

	metric(out, "konfig_tasks_dispatched_total", "counter", "Tasks published to agents, by type.")
	m.tasksDispatched.write(out, "konfig_tasks_dispatched_total")

	metric(out, "konfig_task_dispatch_failures_total", "counter", "Tasks that could not be published.")
	fmt.Fprintf(out, "konfig_task_dispatch_failures_total %d\n", m.dispatchFailed)

	metric(out, "konfig_jobs_total", "counter", "Fleet fan-outs started, by function.")
	m.jobs.write(out, "konfig_jobs_total")

	metric(out, "konfig_job_targets_total", "counter", "Agents targeted by fan-outs, by function.")
	m.jobTargets.write(out, "konfig_job_targets_total")

	metric(out, "konfig_converge_resources_total", "counter", "Resources converged since start, by outcome.")
	for _, verdict := range []types.Verdict{types.VerdictChanged, types.VerdictFailed, types.VerdictSkipped, types.VerdictUnchanged} {
		fmt.Fprintf(out, "konfig_converge_resources_total{outcome=%q} %d\n", verdict, m.resources[verdict])
	}

	metric(out, "konfig_converges_total", "counter", "Converges since start, by result.")
	fmt.Fprintf(out, "konfig_converges_total{result=\"completed\"} %d\n", m.convergesCompleted)
	fmt.Fprintf(out, "konfig_converges_total{result=\"failed\"} %d\n", m.convergesFailed)

	metric(out, "konfig_task_timeouts_total", "counter", "Tasks failed by the timeout sweep for never returning a result.")
	fmt.Fprintf(out, "konfig_task_timeouts_total %d\n", m.timedOut)

	metric(out, "konfig_converge_duration_seconds", "histogram", "Converge round-trip duration, dispatch to result.")
	m.convergeDuration.write(out, "konfig_converge_duration_seconds", "")

	// Sorted, so a diff of two scrapes is a diff of values rather than of map
	// iteration order.
	metric(out, "konfig_resource_duration_seconds", "histogram", "How long one resource check took, by kind.")
	kinds := make([]string, 0, len(m.resourceDuration))
	for kind := range m.resourceDuration {
		kinds = append(kinds, kind)
	}
	sort.Strings(kinds)
	for _, kind := range kinds {
		m.resourceDuration[kind].write(out, "konfig_resource_duration_seconds", fmt.Sprintf("kind=%q", kind))
	}

	metric(out, "konfig_drift_sweeps_total", "counter", "Drift sweeps completed.")
	fmt.Fprintf(out, "konfig_drift_sweeps_total %d\n", m.sweeps)

	metric(out, "konfig_drift_sweep_agents", "gauge", "Agents converged by the last drift sweep.")
	fmt.Fprintf(out, "konfig_drift_sweep_agents %d\n", m.sweepAgents)

	metric(out, "konfig_drift_sweep_duration_seconds", "histogram", "Drift sweep duration. A sweep is paced across the drift interval by design.")
	m.sweepDuration.write(out, "konfig_drift_sweep_duration_seconds", "")

	metric(out, "konfig_drift_sweep_overruns_total", "counter", "Drift sweeps that did not finish inside the drift interval.")
	fmt.Fprintf(out, "konfig_drift_sweep_overruns_total %d\n", m.sweepOverruns)

	metric(out, "konfig_drift_interval_seconds", "gauge", "The configured drift interval, so an alert on the overrun need not hardcode it.")
	fmt.Fprintf(out, "konfig_drift_interval_seconds %g\n", m.sweepInterval.Seconds())

	metric(out, "konfig_git_syncs_total", "counter", "Git source syncs attempted, by outcome.")
	m.gitSyncs.write(out, "konfig_git_syncs_total")

	metric(out, "konfig_events_total", "counter", "Fleet events emitted, by category.")
	m.events.write(out, "konfig_events_total")

	metric(out, "konfig_events_dropped_total", "counter", "Fleet events discarded because the publish queue was full.")
	fmt.Fprintf(out, "konfig_events_dropped_total %d\n", m.eventsDropped)

	metric(out, "konfig_reactor_fires_total", "counter", "Reactor actions, by outcome.")
	m.reactorFires.write(out, "konfig_reactor_fires_total")
}

// observeEvent records one emitted fleet event.
//
// Labelled by category rather than by name: the categories are a closed set the
// catalogue declares, while a name can carry an agent id or a resource name and
// would grow the series with the fleet.
func (m *metrics) observeEvent(category string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.events.inc(fmt.Sprintf("category=%q", knownEventCategory(category)))
}

// observeEventDropped records an event the publish queue could not take.
//
// This is the one that matters most and had only a log line: a dropped event is
// a reactor that never fires, so the fleet silently stops acting on itself under
// exactly the load that makes acting most useful.
func (m *metrics) observeEventDropped() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.eventsDropped++
}

// observeReactorFire records one reactor action and how it went.
func (m *metrics) observeReactorFire(outcome string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.reactorFires.inc(fmt.Sprintf("outcome=%q", outcome))
}

// knownEventCategory bounds the label to the categories the catalogue declares.
func knownEventCategory(category string) string {
	switch category {
	case "agent", "config", "state", "job", "beacon", "reactor", "orchestration", "schedule", "run":
		return category
	default:
		return "other"
	}
}

// ---------------------------------------------------------------------------
// the HTTP middleware

// statusRecorder captures the status code, which http.ResponseWriter does not
// expose. Defaults to 200 because a handler that writes a body without calling
// WriteHeader has served a 200.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (r *statusRecorder) WriteHeader(status int) {
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *statusRecorder) Write(b []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.ResponseWriter.Write(b)
}

// Flush forwards to the wrapped writer.
//
// Wrapping a ResponseWriter hides every optional interface it implements, and
// konfig's streaming endpoints assert for this one directly: `/jobs/{id}/stream`
// and `/events` both do `w.(http.Flusher)` and answer **500 streaming
// unsupported** when it fails. Adding the middleware without this took out
// server-sent events entirely - the job stream the console and the fan-out
// benchmark both read, which is what caught it.
func (r *statusRecorder) Flush() {
	if flusher, ok := r.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

// Unwrap lets http.ResponseController reach the original writer, so a handler
// using the modern API (read/write deadlines, and Flush through the controller)
// gets the real one rather than this wrapper. Cheap insurance against the same
// class of breakage as Flush above, for the interfaces nothing asserts today.
func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

// instrument records every served request.
//
// Wrapped outside the router rather than registered as mux middleware so it also
// sees requests that match no route: a 404 storm from a misconfigured client is
// exactly the thing worth seeing, and mux middleware never runs for an unmatched
// request. The cost of sitting outside is that the route has to be resolved
// here, by asking the router to match without serving - `mux.CurrentRoute`
// reads a value the router puts on the request it passes *inward*, which this
// layer never sees.
// The scrape does not measure itself: it would be the most frequent route in
// every deployment and says nothing about the fleet. A handler that returned
// without writing anything is recorded as the 200 net/http sends.
func (cp *Controlplane) instrument(router *mux.Router, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {

		if r.URL.Path == "/metrics" {
			next.ServeHTTP(w, r)
			return
		}

		started := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, status: 0}

		cp.metrics.requestStarted()
		defer cp.metrics.requestFinished()

		next.ServeHTTP(recorder, r)

		status := recorder.status
		if status == 0 {
			status = http.StatusOK
		}
		cp.metrics.observeRequest(r.Method, routeTemplate(router, r), status, time.Since(started))
	})
}

// knownMethod collapses a request method to the set this API serves, because a
// label's cardinality has to be bounded by something the process controls and
// r.Method is not.
//
// HTTP allows any RFC 7230 token as a method, and instrument wraps the whole
// chain - it records after next.ServeHTTP regardless of a 401, 404 or 405 - so
// `PROBE1 / HTTP/1.1` from an unauthenticated caller added a permanent entry
// to the counter's map. The map never shrinks, so that is unbounded process
// memory and an unbounded scrape body; worse, counters.write sorts every key
// while holding the same mutex requestStarted and requestFinished take, so
// past a few hundred thousand series each scrape stalls every in-flight
// request. Go's request-line limit is MaxHeaderBytes+4096, so one request
// could add a ~1 MiB key. routeTemplate already does exactly this collapse for
// the path; the method was the half that was left raw.
func knownMethod(method string) string {

	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut,
		http.MethodPatch, http.MethodDelete, http.MethodOptions:
		return method
	default:
		return "other"
	}
}

// knownTaskType collapses a task type to the set an agent can actually run.
//
// The type reaches observeDispatch from the POST /agents/{id}/tasks request
// body, and PublishToAgent returns nil whether or not anything is subscribed,
// so any string at all was minted as a label. Three problems in one: unbounded
// cardinality from a tenant-supplied value; tenant data on an endpoint served
// without authentication, which this file's own header promises carries "never
// an organisation id, a repo url, an agent id or a resource name"; and a
// broken exposition, because %q is Go quoting rather than Prometheus escaping
// - a tab or a control character in the type renders an escape the text format
// does not define, and a rejected sample fails the whole scrape, so every
// konfig_* series disappears until the process restarts.
//
// The set is the arms of executeTaskType in internal/agent/main.go plus the
// "state" dispatch, which is the one the converge path uses.
func knownTaskType(taskType string) string {

	switch taskType {
	case "state", "ping", "shell", "file", "file_read", "package", "service", "reboot", "query":
		return taskType
	default:
		return "other"
	}
}

// routeTemplate is the registered path pattern for a request, which is what
// bounds the cardinality of the route label: "/agents/{id}" is one series
// however many agents there are, where r.URL.Path would be one per host.
//
// An unmatched request collapses to a single "unmatched" label for the same
// reason - a scanner probing random paths must not be able to grow the scrape,
// which would turn the metrics endpoint into a memory leak addressable from
// outside.
// A request that matches a path but not its method (405) also collapses to
// "unmatched": mux reports the mismatch but does not hand back the route it
// belonged to, and reconstructing it would mean walking the table by hand for a
// status that is rare and already visible in the status label.
func routeTemplate(router *mux.Router, r *http.Request) string {

	var match mux.RouteMatch
	if !router.Match(r, &match) || match.Route == nil {
		return "unmatched"
	}

	template, err := match.Route.GetPathTemplate()
	if err != nil || template == "" {
		return "unmatched"
	}
	return template
}

// ---------------------------------------------------------------------------
// the endpoint

// agentCountTTL bounds how often a scrape reads the agent table. Prometheus
// scrapes every 15s by default and a fleet's status counts do not move faster
// than that in any way worth alerting on, so a short cache keeps the endpoint
// from turning a monitoring interval into a database read interval.
const agentCountTTL = 10 * time.Second

// agentCounts returns the number of agents by status, cached briefly.
//
// The cache lives on the metrics type rather than on the controlplane because
// it is the one number on /metrics that cannot be accumulated as it happens: an
// agent's status changes without this process doing anything, so it has to be
// read. Everything else here is counted at the moment it occurs, which is why a
// scrape never walks a table.
// The last known counts are served rather than zeros: a scrape reporting a
// fleet of nothing because one query failed would fire every fleet-size alert
// at once.
func (m *metrics) agentCounts(list func() ([]*types.Agent, error)) map[string]int {

	m.agentCountMu.Lock()
	defer m.agentCountMu.Unlock()

	if time.Since(m.agentCountAt) < agentCountTTL && m.agentCount != nil {
		return m.agentCount
	}

	counts := map[string]int{"online": 0, "offline": 0, "unreachable": 0}
	agents, err := list()
	if err != nil {
		if m.agentCount != nil {
			return m.agentCount
		}
		return counts
	}
	for _, agent := range agents {
		counts[string(agent.Status)]++
	}

	m.agentCount = counts
	m.agentCountAt = time.Now()
	return counts
}

// metricsHandler serves the Prometheus exposition.
//
// Build info is the conventional info-gauge, always 1 and carrying the labels: a
// fleet mid-rollout is deliberately running two versions, and a metric that
// cannot say which one it came from cannot be compared across the rollout. The
// bus is included because an agent whose connection keeps dropping looks
// exactly like a quiet fleet from every other number here, and the database
// because its exhaustion is the other thing invisible until requests start
// queueing. Git sync age and errors come from columns that already exist, and a
// source that stopped syncing is a fleet quietly running last week's
// configuration.
func (cp *Controlplane) metricsHandler(w http.ResponseWriter, r *http.Request) {

	out := &strings.Builder{}

	metric(out, "konfig_up", "gauge", "1 when the controlplane is serving.")
	fmt.Fprintln(out, "konfig_up 1")

	build := version.Current()
	metric(out, "konfig_build_info", "gauge", "Build information; always 1.")
	fmt.Fprintf(out, "konfig_build_info{version=%q,commit=%q,go=%q} 1\n", build.Version, build.Commit, build.Go)

	counts := cp.metrics.agentCounts(func() ([]*types.Agent, error) { return cp.storage.ListAgents(r.Context()) })
	metric(out, "konfig_agents", "gauge", "Number of enrolled agents by status.")
	statuses := make([]string, 0, len(counts))
	for status := range counts {
		statuses = append(statuses, status)
	}
	sort.Strings(statuses)
	for _, status := range statuses {
		fmt.Fprintf(out, "konfig_agents{status=%q} %d\n", status, counts[status])
	}

	cp.metrics.write(out)

	connected, reconnects := cp.messageBus.Stats()
	metric(out, "konfig_nats_connected", "gauge", "1 when the controlplane's NATS connection is up.")
	fmt.Fprintf(out, "konfig_nats_connected %d\n", boolGauge(connected))
	metric(out, "konfig_nats_reconnects_total", "counter", "NATS reconnections since start.")
	fmt.Fprintf(out, "konfig_nats_reconnects_total %d\n", reconnects)

	if cp.authDB != nil {
		stats := cp.authDB.Stats()
		metric(out, "konfig_db_connections", "gauge", "Database connections by state.")
		fmt.Fprintf(out, "konfig_db_connections{state=\"in_use\"} %d\n", stats.InUse)
		fmt.Fprintf(out, "konfig_db_connections{state=\"idle\"} %d\n", stats.Idle)
		metric(out, "konfig_db_wait_total", "counter", "Times a query waited for a free connection.")
		fmt.Fprintf(out, "konfig_db_wait_total %d\n", stats.WaitCount)

		cp.writeGitSourceMetrics(r.Context(), out)
	}

	w.Header().Set("Content-Type", "text/plain; version=0.0.4")
	w.Write([]byte(out.String()))
}

// writeGitSourceMetrics reports how long ago each organisation last synced and
// how many sources are currently failing. Counts and ages only: no repo url and
// no organisation label, since the endpoint is public.
func (cp *Controlplane) writeGitSourceMetrics(ctx context.Context, out *strings.Builder) {

	sources, err := queries.ListGitSources(ctx, cp.authDB)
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
