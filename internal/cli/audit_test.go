package cli

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// serveQuery stands in for the controlplane and records the query it was asked
// with, which is the half of `konfig audit` worth testing: the filters are only
// useful if they reach the API as the API spells them.
func serveQuery(t *testing.T, body string) (*httptest.Server, *string, *string) {
	t.Helper()

	var path, query string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path, query = r.URL.Path, r.URL.RawQuery
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	return server, &path, &query
}

// The envelope /audit actually sends. It says "entries" where the other paged
// routes say "items", and a fixture that guessed "items" would pass against a
// CLI that prints nothing.
const auditPage = `{"entries":[
	{"id":"11111111-1111-1111-1111-111111111111","actor_kind":"user",
	 "actor_id":"22222222-2222-2222-2222-222222222222","action":"run_function",
	 "target":"web-01","outcome":"success","created_at":"2026-08-20T09:00:00Z"},
	{"id":"33333333-3333-3333-3333-333333333333","actor_kind":"schedule",
	 "actor_label":"nightly-converge","action":"converge",
	 "target":"role=web","outcome":"success","created_at":"2026-08-20T09:05:00Z"}
],"total":2}`

func TestAuditListsTheTrail(t *testing.T) {

	server, path, _ := serveQuery(t, auditPage)

	output, err := captureOutput(t, func() error {
		return cmdAudit([]string{"--endpoint", server.URL})
	})
	if err != nil {
		t.Fatal(err)
	}

	if *path != "/audit" {
		t.Errorf("asked for %q, want /audit", *path)
	}
	for _, want := range []string{"run_function", "web-01", "success", "2026-08-20T09:00:00Z"} {
		if !strings.Contains(output, want) {
			t.Errorf("output missing %q:\n%s", want, output)
		}
	}
}

// A machine actor carries a label and no user id. Printing the id would leave
// the column empty for exactly the entries nobody can otherwise attribute,
// which is the case the audit trail exists for.
func TestAuditNamesMachineActors(t *testing.T) {

	server, _, _ := serveQuery(t, auditPage)

	output, err := captureOutput(t, func() error {
		return cmdAudit([]string{"--endpoint", server.URL})
	})
	if err != nil {
		t.Fatal(err)
	}

	if !strings.Contains(output, "schedule:nightly-converge") {
		t.Errorf("machine actor not named:\n%s", output)
	}
	if !strings.Contains(output, "user:22222222-2222-2222-2222-222222222222") {
		t.Errorf("user actor not named:\n%s", output)
	}
}

func TestAuditFiltersReachTheAPI(t *testing.T) {

	server, _, query := serveQuery(t, auditPage)

	_, err := captureOutput(t, func() error {
		return cmdAudit([]string{"--endpoint", server.URL,
			"--action", "run_function",
			"--actor", "22222222-2222-2222-2222-222222222222",
			"--limit", "50"})
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, want := range []string{"action=run_function", "actor=22222222", "limit=50"} {
		if !strings.Contains(*query, want) {
			t.Errorf("query %q missing %q", *query, want)
		}
	}
}

// --since takes what an operator types. The API compares RFC3339 only, so a
// duration is converted here rather than pushed back onto the shell.
//
// A typo must not be read as "no filter" and silently widen the read.
func TestAuditSinceAcceptsDurationAndTimestamp(t *testing.T) {

	stamp, err := sinceTimestamp("2026-08-01T00:00:00Z")
	if err != nil || stamp != "2026-08-01T00:00:00Z" {
		t.Errorf("timestamp passthrough = %q, %v", stamp, err)
	}

	stamp, err = sinceTimestamp("24h")
	if err != nil {
		t.Fatalf("duration: %v", err)
	}
	parsed, err := time.Parse(time.RFC3339, stamp)
	if err != nil {
		t.Fatalf("duration produced %q, which is not RFC3339: %v", stamp, err)
	}
	age := time.Since(parsed)
	if age < 23*time.Hour || age > 25*time.Hour {
		t.Errorf("--since 24h resolved to %s, which is %s ago", stamp, age)
	}

	if _, err := sinceTimestamp("yesterday"); err == nil {
		t.Error("--since yesterday was accepted; want a usage error")
	}
}

// The other listings pass no query at all, which is what keeps the filters hook
// invisible to them.
func TestListingWithoutFiltersAsksAPlainPath(t *testing.T) {

	server, path, query := serveQuery(t, `[]`)

	if _, err := captureOutput(t, func() error {
		return cmdProfiles([]string{"--endpoint", server.URL})
	}); err != nil {
		t.Fatal(err)
	}

	if *path != "/profiles" || *query != "" {
		t.Errorf("asked for %q?%q, want /profiles with no query", *path, *query)
	}
}

// `jobs rerun` prints the new job's id, not the old one: the rerun is a new job
// so the failed run survives in history, and an operator following the retry
// must be following the right id.
func TestJobsRerunReportsTheNewJob(t *testing.T) {

	server, path, _ := serveQuery(t, `{"job":{"id":"job-2","function":"converge","total":2},
		"agents":["web-01","web-02"]}`)

	output, err := captureOutput(t, func() error {
		return cmdJobs([]string{"--endpoint", server.URL, "rerun", "job-1"})
	})
	if err != nil {
		t.Fatal(err)
	}

	if *path != "/jobs/job-1/rerun" {
		t.Errorf("asked for %q, want /jobs/job-1/rerun", *path)
	}
	for _, want := range []string{"job-2", "2 agent(s)", "web-01", "web-02"} {
		if !strings.Contains(output, want) {
			t.Errorf("output missing %q:\n%s", want, output)
		}
	}
	if strings.Contains(output, "job job-1:") {
		t.Errorf("printed the old job id as the run to follow:\n%s", output)
	}
}
