package cli

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// jobServer stands in for a controlplane whose whole fleet failed.
//
// The dispatch reply and the SSE stream are separate endpoints, which is the
// shape the bug lived in: the envelope from POST /run says nothing about
// outcomes, and everything that decides the exit status arrives on the stream.
func jobServer(t *testing.T, agents ...string) *httptest.Server {
	t.Helper()

	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {

		if strings.HasSuffix(r.URL.Path, "/stream") {
			w.Header().Set("Content-Type", "text/event-stream")
			reported := make([]string, 0, len(agents))
			for _, agent := range agents {
				fmt.Fprintf(w, "event: result\ndata: {\"agent_id\":%q,\"status\":\"failed\",\"error\":\"boom\"}\n\n", agent)
				reported = append(reported, fmt.Sprintf("{\"agent_id\":%q,\"status\":\"failed\",\"error\":\"boom\"}", agent))
			}
			fmt.Fprintf(w, "event: done\ndata: {\"id\":\"job-1\",\"returned\":%d,\"total\":%d,\"agents\":[%s]}\n\n",
				len(agents), len(agents), strings.Join(reported, ","))
			return
		}

		w.Header().Set("Content-Type", "application/json")
		quoted := make([]string, 0, len(agents))
		for _, agent := range agents {
			quoted = append(quoted, fmt.Sprintf("%q", agent))
		}
		fmt.Fprintf(w, `{"job":{"id":"job-1"},"agents":[%s],"offline":0}`, strings.Join(quoted, ","))
	}))
}

// `konfig run -o json` used to return the dispatch envelope and exit 0 with
// every agent failed.
//
// The envelope carries the job id, the agents the job was sent *to*, and an
// offline count - no status, no error, and nothing a script could branch on. So
// the mode that exists for scripting was the one mode that could not see a
// failure, and `jq -e '.job.id'` succeeded on a fleet-wide outage.
func TestRunReportsFailureInJSONModeToo(t *testing.T) {

	server := jobServer(t, "web-01", "web-02")
	defer server.Close()

	output, err := captureOutput(t, func() error {
		return cmdRun([]string{"--endpoint", server.URL, "--agent", "web-01", "--agent", "web-02", "-o", "json", "ping"})
	})

	if err == nil {
		t.Fatal("a run in which every agent failed reported success")
	}
	if got := exitCodeFor(err); got != exitFailed {
		t.Errorf("exit code = %d, want %d", got, exitFailed)
	}

	// One document, not the envelope and not a stream of results: the point of
	// the mode is that `| jq` works.
	var report map[string]any
	if err := json.Unmarshal([]byte(output), &report); err != nil {
		t.Fatalf("-o json did not produce one JSON document: %v\n%s", err, output)
	}
	if report["total"] == nil || report["agents"] == nil {
		t.Errorf("the document does not carry the outcome: %v", report)
	}
	if strings.Contains(output, "dispatched to") {
		t.Errorf("human narration reached the document:\n%s", output)
	}
}

// And the same run still exits 0 when the agents succeed, so the gate above is
// a gate rather than a wall.
func TestRunSucceedsInJSONModeWhenTheFleetSucceeds(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/stream") {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "event: done\ndata: {\"id\":\"job-1\",\"returned\":1,\"total\":1,"+
				"\"agents\":[{\"agent_id\":\"web-01\",\"status\":\"completed\"}]}\n\n")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"job":{"id":"job-1"},"agents":["web-01"],"offline":0}`)
	}))
	defer server.Close()

	output, err := captureOutput(t, func() error {
		return cmdRun([]string{"--endpoint", server.URL, "--agent", "web-01", "-o", "json", "ping"})
	})
	if err != nil {
		t.Fatalf("a successful run reported failure: %v", err)
	}
	if !json.Valid([]byte(strings.TrimSpace(output))) {
		t.Errorf("-o json did not produce JSON:\n%s", output)
	}
}

// A run with no --fact and no --agent reaches every host in the organisation as
// root, and --targets is a preview in a separate invocation - you type the
// command to look, then retype it to fire, which is exactly the edit where a
// dropped --fact lives. It used to print a warning to stderr and proceed.
func TestAFleetWideRunHasToBeAskedForOutLoud(t *testing.T) {

	server := jobServer(t, "web-01")
	defer server.Close()

	_, err := captureOutput(t, func() error {
		return cmdRun([]string{"--endpoint", server.URL, "ping"})
	})

	if err == nil {
		t.Fatal("a run with no selector and no agent dispatched to the whole organisation")
	}
	if got := exitCodeFor(err); got != exitUsage {
		t.Errorf("exit code = %d, want %d", got, exitUsage)
	}
	if !strings.Contains(err.Error(), "--targets") || !strings.Contains(err.Error(), "--yes") {
		t.Errorf("the message names neither the preview nor the way to proceed:\n  %v", err)
	}

	// --yes is how you say you meant it.
	if _, err := captureOutput(t, func() error {
		return cmdRun([]string{"--endpoint", server.URL, "--yes", "ping"})
	}); exitCodeFor(err) == exitUsage {
		t.Errorf("--yes did not allow a deliberate fleet-wide run: %v", err)
	}
}

// An unrecognised -o was ignored, so a pipeline that typed `-o yaml` or a stale
// `-o jsonl` got tab-aligned prose and a success status - which is the exact
// mismatch between output and exit code that the scheme exists to prevent.
func TestAnUnknownOutputFormatIsRefused(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `[]`)
	}))
	defer server.Close()

	for _, format := range []string{"yaml", "JSON", "jsonl"} {
		_, err := captureOutput(t, func() error {
			return cmdAgents([]string{"--endpoint", server.URL, "-o", format})
		})
		if err == nil {
			t.Errorf("-o %s was accepted and printed the human rendering", format)
			continue
		}
		if got := exitCodeFor(err); got != exitUsage {
			t.Errorf("-o %s: exit code = %d, want %d", format, got, exitUsage)
		}
	}
}

// `konfig jobs cancel` with the id left off fell past both subcommand guards
// into showJob and issued GET /jobs/cancel. The operator believed they had
// cancelled a job; what happened was a 404 lookup of a job named "cancel".
func TestJobsCancelWithoutAnIdIsAUsageError(t *testing.T) {

	reached := ""
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reached = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	}))
	defer server.Close()

	for _, subcommand := range []string{"cancel", "rerun"} {
		_, err := captureOutput(t, func() error {
			return cmdJobs([]string{"--endpoint", server.URL, subcommand})
		})
		if got := exitCodeFor(err); got != exitUsage {
			t.Errorf("jobs %s with no id: exit code = %d, want %d (%v)", subcommand, got, exitUsage, err)
		}
		if reached != "" {
			t.Errorf("jobs %s with no id reached %s", subcommand, reached)
		}
	}
}
