package controlplane

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/mux"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The exposition format is parsed by something that is not konfig, so the thing
// worth testing is the grammar rather than the numbers: a malformed line makes
// Prometheus drop the **whole scrape**, so one bad metric takes the others with
// it and the failure looks like "monitoring is down" rather than "this line is
// wrong".
//
// Exercise every accumulator, so the assertions below run over real output
// rather than over a page of zeroes. A sample is `name[{labels}] value`,
// and the value has to be a number: an unformatted struct or an empty
// string here breaks the scrape. Histogram series carry suffixes the TYPE
// line does not.
func TestExpositionIsWellFormed(t *testing.T) {

	cp := controlplaneWithMetrics(t)

	cp.metrics.observeRequest("GET", "/agents/{id}", 200, 12*time.Millisecond)
	cp.metrics.observeRequest("POST", "/run", 403, 3*time.Millisecond)
	cp.metrics.observeAgentAuth(true)
	cp.metrics.observeAgentAuth(false)
	cp.metrics.observeEnrolment("enrolled")
	cp.metrics.observeDispatch("state", nil)
	cp.metrics.observeDispatch("state", errors.New("bus down"))
	cp.metrics.observeJob("command", 40)
	cp.metrics.observeSweep(3, 90*time.Second, driftCheckInterval)
	cp.metrics.observeGitSync(nil)
	cp.metrics.observeConverge(&types.StateReport{Changed: 2, Unchanged: 5}, false, 1500*time.Millisecond)
	cp.metrics.observeTimeout(1)

	body := scrape(t, cp)

	types := map[string]string{}
	seenHelp := map[string]bool{}
	for _, line := range strings.Split(body, "\n") {
		if line == "" {
			continue
		}

		if strings.HasPrefix(line, "# TYPE ") {
			parts := strings.Fields(line)
			if len(parts) != 4 {
				t.Errorf("malformed TYPE line: %q", line)
				continue
			}
			if _, duplicate := types[parts[2]]; duplicate {
				t.Errorf("%s is declared twice; a scrape must declare a metric once", parts[2])
			}
			types[parts[2]] = parts[3]
			continue
		}
		if strings.HasPrefix(line, "# HELP ") {
			parts := strings.Fields(line)
			if len(parts) < 4 {
				t.Errorf("HELP line with no text: %q", line)
				continue
			}
			seenHelp[parts[2]] = true
			continue
		}
		if strings.HasPrefix(line, "#") {
			continue
		}

		name, value, ok := strings.Cut(line, " ")
		if !ok {
			t.Errorf("sample with no value: %q", line)
			continue
		}
		if _, err := strconv.ParseFloat(strings.TrimSpace(value), 64); err != nil {
			t.Errorf("sample value is not a number: %q", line)
		}
		if strings.Count(name, "{") != strings.Count(name, "}") {
			t.Errorf("unbalanced label braces: %q", line)
		}

		base := name
		if i := strings.Index(base, "{"); i >= 0 {
			base = base[:i]
		}
		for _, suffix := range []string{"_bucket", "_sum", "_count"} {
			if strings.HasSuffix(base, suffix) && types[strings.TrimSuffix(base, suffix)] == "histogram" {
				base = strings.TrimSuffix(base, suffix)
			}
		}
		if _, declared := types[base]; !declared {
			t.Errorf("%s has samples but no TYPE declaration", base)
		}
	}

	for name := range types {
		if !seenHelp[name] {
			t.Errorf("%s has no HELP text", name)
		}
	}
}

// A histogram whose buckets are not cumulative is silently wrong: Prometheus
// computes quantiles from the differences, so a non-monotonic series produces
// negative counts and nonsense percentiles rather than an error anyone sees.
func TestHistogramBucketsAreCumulative(t *testing.T) {

	cp := controlplaneWithMetrics(t)
	for _, seconds := range []float64{0.001, 0.02, 0.2, 3, 30} {
		cp.metrics.observeRequest("GET", "/agents", 200, time.Duration(seconds*float64(time.Second)))
	}

	previous := -1
	var infinity int
	for _, line := range strings.Split(scrape(t, cp), "\n") {
		if !strings.HasPrefix(line, "konfig_http_request_duration_seconds_bucket") {
			continue
		}
		_, value, _ := strings.Cut(line, " ")
		count, err := strconv.Atoi(strings.TrimSpace(value))
		if err != nil {
			t.Fatalf("bucket count is not an integer: %q", line)
		}
		if strings.Contains(line, `le="+Inf"`) {
			infinity = count
			continue
		}
		if count < previous {
			t.Errorf("buckets are not cumulative: %q dropped below %d", line, previous)
		}
		previous = count
	}

	if infinity != 5 {
		t.Errorf("+Inf bucket = %d, want the 5 observations", infinity)
	}
}

// The route label has to be the registered template. Labelling by path would
// mint a series per agent id, so a fleet of a thousand hosts would grow the
// scrape by a thousand lines and keep growing - and an unmatched path would let
// anyone who can reach the port do the same on purpose.
//
// A method the route does not serve collapses to "unmatched" too. mux
// reports the mismatch without handing back the route, and the important
// property - that the label set stays bounded - holds either way. Pinned so
// the behaviour is a decision rather than a surprise to whoever reads a 405
// on a dashboard and goes looking for its route.
func TestRouteLabelIsBoundedByTheTemplate(t *testing.T) {

	router := mux.NewRouter()
	router.HandleFunc("/agents/{id}", func(w http.ResponseWriter, r *http.Request) {}).Methods("GET")
	router.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {}).Methods("GET")

	cases := map[string]string{
		"/agents/web-01":       "/agents/{id}",
		"/agents/db-07":        "/agents/{id}",
		"/health":              "/health",
		"/nothing/here":        "unmatched",
		"/../../etc/passwd":    "unmatched",
		"/agents/web-01/extra": "unmatched",
	}

	for path, want := range cases {
		request := httptest.NewRequest("GET", path, nil)
		if got := routeTemplate(router, request); got != want {
			t.Errorf("routeTemplate(%q) = %q, want %q", path, got, want)
		}
	}

	post := httptest.NewRequest("POST", "/health", nil)
	if got := routeTemplate(router, post); got != "unmatched" {
		t.Errorf("routeTemplate for a method mismatch = %q, want unmatched", got)
	}
}

// The middleware must record the status the client actually received, including
// the one net/http writes implicitly when a handler writes a body without
// calling WriteHeader.
func TestInstrumentRecordsTheStatus(t *testing.T) {

	cp := controlplaneWithMetrics(t)

	router := mux.NewRouter()
	router.HandleFunc("/implicit", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("ok"))
	})
	router.HandleFunc("/explicit", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	})
	router.HandleFunc("/silent", func(w http.ResponseWriter, r *http.Request) {})

	handler := cp.instrument(router, router)
	for _, path := range []string{"/implicit", "/explicit", "/silent"} {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", path, nil))
	}

	body := scrape(t, cp)
	for _, want := range []string{
		`konfig_http_requests_total{method="GET",route="/implicit",status="200"} 1`,
		`konfig_http_requests_total{method="GET",route="/explicit",status="418"} 1`,
		`konfig_http_requests_total{method="GET",route="/silent",status="200"} 1`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %q", want)
		}
	}
}

// The scrape must not count itself: it would be the most frequent route in every
// deployment and says nothing about the fleet.
func TestTheScrapeDoesNotCountItself(t *testing.T) {

	cp := controlplaneWithMetrics(t)
	router := mux.NewRouter()
	router.HandleFunc("/metrics", cp.metricsHandler).Methods("GET")

	handler := cp.instrument(router, router)
	for i := 0; i < 3; i++ {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/metrics", nil))
	}

	if body := scrape(t, cp); strings.Contains(body, `route="/metrics"`) {
		t.Error("the scrape is measuring itself")
	}
}

// The security-relevant counters are present from the first scrape. An alert on
// a refusal rate cannot fire against a series that does not exist yet, which is
// precisely the moment it needs to.
func TestRefusalCountersExistBeforeAnyRefusal(t *testing.T) {

	body := scrape(t, controlplaneWithMetrics(t))

	for _, want := range []string{
		`konfig_agent_auth_total{result="refused"} 0`,
		`konfig_agent_auth_total{result="accepted"} 0`,
		`konfig_enrolments_total{result="refused"} 0`,
		`konfig_git_syncs_total{result="failure"} 0`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing zero-valued series %q; an alert would have nothing to read", want)
		}
	}
}

func controlplaneWithMetrics(t *testing.T) *Controlplane {
	t.Helper()
	return NewControlplane(storage.NewFake(), nil)
}

func scrape(t *testing.T, cp *Controlplane) string {
	t.Helper()

	recorder := httptest.NewRecorder()
	cp.metricsHandler(recorder, httptest.NewRequest("GET", "/metrics", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("scrape returned %d", recorder.Code)
	}
	return recorder.Body.String()
}

// Wrapping a ResponseWriter hides every optional interface it implements, and
// konfig has two endpoints that assert for http.Flusher directly and answer
// "500 streaming unsupported" when the assertion fails: the job stream and the
// event stream. Adding the metrics middleware without forwarding Flush took
// server-sent events out entirely, and no unit test noticed - the fan-out
// benchmark did, one layer further out.
//
// Exactly what streamJob and streamEvents do. And the wrapper hands the
// real writer back to anything using the modern controller API rather than
// a direct assertion.
func TestInstrumentDoesNotBreakStreaming(t *testing.T) {

	cp := controlplaneWithMetrics(t)

	router := mux.NewRouter()
	router.HandleFunc("/stream", func(w http.ResponseWriter, r *http.Request) {
		flusher, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "streaming unsupported", http.StatusInternalServerError)
			return
		}
		fmt.Fprint(w, "event: done\ndata: {}\n\n")
		flusher.Flush()
	})

	recorder := httptest.NewRecorder()
	cp.instrument(router, router).ServeHTTP(recorder, httptest.NewRequest("GET", "/stream", nil))

	if recorder.Code != http.StatusOK {
		t.Fatalf("streaming through the middleware returned %d: %s", recorder.Code, recorder.Body.String())
	}
	if !strings.Contains(recorder.Body.String(), "event: done") {
		t.Errorf("the stream body did not survive the middleware: %q", recorder.Body.String())
	}

	if _, ok := any(&statusRecorder{ResponseWriter: recorder}).(interface {
		Unwrap() http.ResponseWriter
	}); !ok {
		t.Error("statusRecorder does not implement Unwrap, so ResponseController cannot reach the real writer")
	}
}
