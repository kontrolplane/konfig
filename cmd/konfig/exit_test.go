package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestExitCodeFor(t *testing.T) {

	cases := []struct {
		name string
		err  error
		want int
	}{
		{"no error", nil, exitOK},
		{"usage", usageErrorf("usage: konfig test --agent <id>"), exitUsage},
		{"failure", failedErrorf("2 of 5 agent(s) failed"), exitFailed},
		{"unauthorized", unauthorized("401 Unauthorized", ""), exitUnreachable},
		// An error nobody classified must still fail rather than defaulting to
		// success.
		{"unclassified", errors.New("something went wrong"), exitFailed},
		// The code survives wrapping, so a caller can add context.
		{"wrapped", fmt.Errorf("reading the fleet: %w", usageErrorf("bad flag")), exitUsage},
	}

	for _, tc := range cases {
		if got := exitCodeFor(tc.err); got != tc.want {
			t.Errorf("%s: exitCodeFor = %d, want %d", tc.name, got, tc.want)
		}
	}
}

// A dry run whose task failed on the host is not a successful dry run: reporting
// the failure and exiting 0 is what made `konfig test` unusable as a CI gate.
func TestTestFailsWhenTheTaskFailed(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost {
			w.Write([]byte(`{"id":"t1","agent_id":"web-01","status":"pending"}`))
			return
		}
		w.Write([]byte(`{"id":"t1","agent_id":"web-01","task_type":"state","status":"failed",
			"error":"file.motd: permission denied"}`))
	}))
	defer server.Close()

	_, err := captureOutput(t, func() error {
		return cmdTest([]string{"--endpoint", server.URL, "--agent", "web-01"})
	})
	if err == nil {
		t.Fatal("a failed dry-run task reported success")
	}
	if got := exitCodeFor(err); got != exitFailed {
		t.Errorf("exit code = %d, want %d", got, exitFailed)
	}
}

func TestTestSucceedsWhenTheTaskCompleted(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost {
			w.Write([]byte(`{"id":"t1","agent_id":"web-01","status":"pending"}`))
			return
		}
		w.Write([]byte(`{"id":"t1","agent_id":"web-01","task_type":"state","status":"completed",
			"result":"file.motd: would change"}`))
	}))
	defer server.Close()

	output, err := captureOutput(t, func() error {
		return cmdTest([]string{"--endpoint", server.URL, "--agent", "web-01"})
	})
	if err != nil {
		t.Fatalf("a completed dry run reported failure: %v", err)
	}
	if !strings.Contains(output, "would change") {
		t.Errorf("expected the report:\n%s", output)
	}
}

// -o json was claimed everywhere and ignored by test entirely, so the one
// command whose output a CI job wants to parse printed prose.
func TestTestHonoursJSONOutput(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodPost {
			w.Write([]byte(`{"id":"t1","agent_id":"web-01","status":"pending"}`))
			return
		}
		w.Write([]byte(`{"id":"t1","agent_id":"web-01","task_type":"state","status":"completed","result":"file.motd: would change"}`))
	}))
	defer server.Close()

	output, err := captureOutput(t, func() error {
		return cmdTest([]string{"--endpoint", server.URL, "--agent", "web-01", "-o", "json"})
	})
	if err != nil {
		t.Fatal(err)
	}

	var task map[string]any
	if err := json.Unmarshal([]byte(output), &task); err != nil {
		t.Fatalf("-o json did not produce JSON: %v\n%s", err, output)
	}
	if task["status"] != "completed" {
		t.Errorf("unexpected task: %v", task)
	}
}

// A refused connection should say where konfig looked and which port compose
// publishes: the mismatch a first run hits, and one the bare error never named.
func TestUnreachableNamesTheEndpointAndPort(t *testing.T) {

	o := &opts{endpoint: "http://127.0.0.1:1"}
	_, err := o.do("GET", "/agents", nil)
	if err == nil {
		t.Fatal("expected a connection failure")
	}
	if got := exitCodeFor(err); got != exitUnreachable {
		t.Errorf("exit code = %d, want %d", got, exitUnreachable)
	}
	if !strings.Contains(err.Error(), "10720") || !strings.Contains(err.Error(), "127.0.0.1:1") {
		t.Errorf("error should name the endpoint tried and the compose port: %v", err)
	}
}

// An expired session is not a failure of the work: it is a session to renew, and
// the message should say how.
func TestUnauthorizedPointsAtLogin(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
	}))
	defer server.Close()

	o := &opts{endpoint: server.URL}
	_, err := o.do("GET", "/agents", nil)
	if err == nil {
		t.Fatal("expected an error")
	}
	if got := exitCodeFor(err); got != exitUnreachable {
		t.Errorf("exit code = %d, want %d", got, exitUnreachable)
	}
	if !strings.Contains(err.Error(), "konfig login") {
		t.Errorf("error should name the fix: %v", err)
	}
}

// Every subcommand's -h was a bare flag dump: no synopsis, no example, and no
// mention of the rules that decide what a run targets. The rules that only
// existed in the docs are the ones worth checking are here.
func TestRunHelpCarriesTheTargetingRules(t *testing.T) {

	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	var buffer bytes.Buffer
	fs.SetOutput(&buffer)
	fs.Var(&factList{}, "fact", "target by a fact")
	describe(fs, synopsis{
		use:      "run [--fact k=v] <function>",
		summary:  "run a function on every agent the targeting matches.",
		examples: []string{"konfig run --fact role=web command 'uptime'"},
		notes:    []string{"--fact is repeatable and every one must match (AND, never OR)."},
	})

	fs.Usage()
	help := buffer.String()

	for _, want := range []string{
		"konfig run",                 // the synopsis, not "Usage of run:"
		"run a function on every",    // what it does
		"examples:",                  // something to copy
		"konfig run --fact role=web", // a real command line
		"AND, never OR",              // the rule that decides what it targets
		"-fact",                      // the flags are still there
	} {
		if !strings.Contains(help, want) {
			t.Errorf("help is missing %q:\n%s", want, help)
		}
	}
}
