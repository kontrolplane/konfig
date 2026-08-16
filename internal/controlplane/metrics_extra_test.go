package controlplane

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// /metrics served `konfig_up 1`, hardcoded, and a gauge of agents by status,
// which made the process that runs a root shell across a fleet the least
// observable component in its own stack. These are the numbers that answer "is
// konfig healthy" - a converge outcome, a duration, a timeout, the bus - and
// each is here because its absence hides a specific failure.
func TestMetricsReportWhatMatters(t *testing.T) {

	cp := NewControlplane(storage.NewMemory(), nil)

	cp.metrics.observeConverge(&types.StateReport{Changed: 2, Unchanged: 5, Failed: 1, Skipped: 1}, true, 3*time.Second)
	cp.metrics.observeConverge(&types.StateReport{Unchanged: 8}, false, 400*time.Millisecond)
	cp.metrics.observeTimeout(2)

	recorder := httptest.NewRecorder()
	cp.metricsHandler(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))

	body := recorder.Body.String()

	for _, want := range []string{
		// Outcomes, summed across converges.
		`konfig_converge_resources_total{outcome="changed"} 2`,
		`konfig_converge_resources_total{outcome="unchanged"} 13`,
		`konfig_converge_resources_total{outcome="failed"} 1`,
		`konfig_converge_resources_total{outcome="skipped"} 1`,
		// A converge that failed as a whole is counted apart from the resources
		// inside it: one failed resource of nine is not a failed fleet.
		`konfig_converges_total{result="completed"} 1`,
		`konfig_converges_total{result="failed"} 1`,
		// A task the sweep gave up on has no result to be counted from, so it
		// needs its own counter or it is invisible.
		"konfig_task_timeouts_total 2",
		// The bus: a fleet that looks quiet because the connection keeps dropping
		// is otherwise indistinguishable from a fleet with nothing to say.
		"konfig_nats_connected 0",
		"konfig_nats_reconnects_total 0",
		"konfig_build_info{version=",
		"konfig_up 1",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("metrics are missing %q", want)
		}
	}

	// The histogram is cumulative and its buckets are ordered, which is what
	// makes it a histogram rather than a set of counters that happen to share a
	// name. 0.4s falls in every bucket from 0.5 up; 3s from 5 up.
	for _, want := range []string{
		`konfig_converge_duration_seconds_bucket{le="0.1"} 0`,
		`konfig_converge_duration_seconds_bucket{le="0.5"} 1`,
		`konfig_converge_duration_seconds_bucket{le="5"} 2`,
		`konfig_converge_duration_seconds_bucket{le="+Inf"} 2`,
		"konfig_converge_duration_seconds_count 2",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("histogram is missing %q:\n%s", want, body)
		}
	}
}

// The endpoint is public, so it must never carry per-organisation data: an
// agent id, a repo url or an organisation label here is readable by anyone who
// can reach the port.
func TestMetricsCarryNoTenantData(t *testing.T) {

	cp := NewControlplane(storage.NewMemory(), nil)
	if err := cp.storage.CreateAgent(&types.Agent{
		Id: "secret-hostname-01", Name: "secret-hostname-01", Status: types.AgentStatusOnline,
	}); err != nil {
		t.Fatal(err)
	}

	recorder := httptest.NewRecorder()
	cp.metricsHandler(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))

	if strings.Contains(recorder.Body.String(), "secret-hostname-01") {
		t.Error("an agent id reached the public metrics endpoint")
	}
	// Counted, though: the number of agents is not tenant data.
	if !strings.Contains(recorder.Body.String(), `konfig_agents{status="online"} 1`) {
		t.Errorf("the agent was not counted:\n%s", recorder.Body.String())
	}
}

// A converge with no structured report still counts as a converge: an older
// agent reports prose, and a metric that ignored it would show a fleet quietly
// doing nothing.
func TestMetricsCountAConvergeWithNoStructuredReport(t *testing.T) {

	cp := NewControlplane(storage.NewMemory(), nil)
	cp.metrics.observeConverge(nil, false, time.Second)

	recorder := httptest.NewRecorder()
	cp.metricsHandler(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))

	if !strings.Contains(recorder.Body.String(), `konfig_converges_total{result="completed"} 1`) {
		t.Error("a converge without a structured report was not counted")
	}
}
