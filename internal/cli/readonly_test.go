package cli

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// serve stands in for the controlplane, answering one path with one body and
// recording what was asked for.
func serve(t *testing.T, body string) (*httptest.Server, *string) {
	t.Helper()

	var asked string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	return server, &asked
}

// TestTasksReadsOneAgentsHistory checks the listing. A converge report is many
// lines, so a list shows the first and leaves the rest to `konfig jobs` and the
// console, and a failed task leads with its error rather than an empty result
// column.
func TestTasksReadsOneAgentsHistory(t *testing.T) {

	server, asked := serve(t, `{"items":[
		{"id":"t1","agent_id":"web-01","task_type":"state","status":"completed",
		 "result":"summary: 1 changed, 0 failed, 0 skipped, 2 unchanged\nfile.motd: changed",
		 "created_at":"2026-08-15T10:00:00Z"},
		{"id":"t2","agent_id":"web-01","task_type":"shell","status":"failed",
		 "error":"exit status 1","created_at":"2026-08-15T10:01:00Z"}
	],"total":2,"page":1,"limit":500}`)

	output, err := captureOutput(t, func() error {
		return cmdTasks([]string{"--endpoint", server.URL, "web-01"})
	})
	if err != nil {
		t.Fatal(err)
	}

	if *asked != "/agents/web-01/tasks" {
		t.Errorf("asked for %q, want /agents/web-01/tasks", *asked)
	}
	if !strings.Contains(output, "summary: 1 changed") || strings.Contains(output, "file.motd") {
		t.Errorf("expected the first line of the report only:\n%s", output)
	}
	if !strings.Contains(output, "exit status 1") {
		t.Errorf("expected the failure to be shown:\n%s", output)
	}
}

func TestTasksNeedsAnAgent(t *testing.T) {
	server, _ := serve(t, `{"items":[],"total":0}`)
	if _, err := captureOutput(t, func() error {
		return cmdTasks([]string{"--endpoint", server.URL})
	}); err == nil {
		t.Error("expected an error naming the missing agent argument")
	}
}

// TestAgentTokenPrintsTheBareToken checks the token prints bare, so it pipes
// straight into an AGENT_TOKEN= without editing.
func TestAgentTokenPrintsTheBareToken(t *testing.T) {

	server, asked := serve(t, `{"agent_token":"tok_abc123"}`)

	output, err := captureOutput(t, func() error {
		return cmdAgentToken([]string{"--endpoint", server.URL})
	})
	if err != nil {
		t.Fatal(err)
	}
	if *asked != "/organisation/agent-token" {
		t.Errorf("asked for %q", *asked)
	}
	if strings.TrimSpace(output) != "tok_abc123" {
		t.Errorf("output = %q, want the bare token", output)
	}
}

// TestModulesDistinguishRequiredParameters checks an empty default reads as
// optional-and-empty rather than required: the distinction the pointer in
// ModuleParameter exists for.
func TestModulesDistinguishRequiredParameters(t *testing.T) {

	server, _ := serve(t, `[{"id":"3f2504e0-4f89-11d3-9a0c-0305e82c3301","name":"firewall","document":"","parameters":[
		{"name":"tcp_ports"},
		{"name":"udp_ports","default":""},
		{"name":"zone","default":"public"}
	]}]`)

	output, err := captureOutput(t, func() error {
		return cmdModules([]string{"--endpoint", server.URL})
	})
	if err != nil {
		t.Fatal(err)
	}

	if !strings.Contains(output, "tcp_ports (required)") {
		t.Errorf("a parameter with no default should read as required:\n%s", output)
	}
	if strings.Contains(output, "udp_ports (required)") {
		t.Errorf("a parameter defaulting to empty is optional:\n%s", output)
	}
	if !strings.Contains(output, `zone="public"`) {
		t.Errorf("expected the default to be shown:\n%s", output)
	}
}

// TestSelectorText renders selectors. The case worth naming is that an empty
// selector matches the whole fleet, the same footgun the run parser guards
// against, and that exists carries no value, so its row must not trail
// whitespace.
func TestSelectorText(t *testing.T) {

	cases := []struct {
		name     string
		selector types.Selector
		want     string
	}{
		{
			name:     "empty",
			selector: types.Selector{},
			want:     "every agent",
		},
		{
			name: "one requirement",
			selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "role", Operator: types.OperatorEquals, Value: "web"},
			}},
			want: "role equals web",
		},
		{
			name: "values operator",
			selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "env", Operator: types.OperatorIn, Values: []string{"prod", "staging"}},
			}},
			want: "env in prod|staging",
		},
		{
			name: "exists",
			selector: types.Selector{Requirements: []types.Requirement{
				{Fact: "datacenter", Operator: types.OperatorExists},
			}},
			want: "datacenter exists",
		},
	}

	for _, tc := range cases {
		if got := selectorText(tc.selector); got != tc.want {
			t.Errorf("%s: selectorText = %q, want %q", tc.name, got, tc.want)
		}
	}
}

// --targets answers "who would this hit" before the command runs rather than
// after. It matches with pkg/targeting, the same function the controlplane runs,
// so a preview cannot disagree with the dispatch it precedes.
//
// Nothing was dispatched: a preview that POSTs is not a preview. Online
// count is the second number an operator needs: matched is not the same as
// "would receive this now".
func TestTargetsPreviewsWithoutDispatching(t *testing.T) {

	var methods []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		methods = append(methods, r.Method+" "+r.URL.Path)
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`[
			{"id":"web-01","status":"online","facts":{"role":"web","env":"prod"}},
			{"id":"web-02","status":"offline","facts":{"role":"web","env":"staging"}},
			{"id":"db-01","status":"online","facts":{"role":"db","env":"prod"}}
		]`))
	}))
	defer server.Close()

	output, err := captureOutput(t, func() error {
		return cmdRun([]string{"--endpoint", server.URL, "--fact", "role=web", "--targets"})
	})
	if err != nil {
		t.Fatal(err)
	}

	for _, call := range methods {
		if strings.HasPrefix(call, "POST") {
			t.Errorf("--targets dispatched: %v", methods)
		}
	}
	if !strings.Contains(output, "web-01") || !strings.Contains(output, "web-02") {
		t.Errorf("expected both web agents:\n%s", output)
	}
	if strings.Contains(output, "db-01") {
		t.Errorf("db-01 does not match role=web:\n%s", output)
	}
	if !strings.Contains(output, "2 agent(s) matched, 1 online") {
		t.Errorf("expected the matched/online summary:\n%s", output)
	}
}

// --agent narrows the selector rather than replacing it, so naming hosts and a
// role targets the intersection and never a wider set than either alone.
//
// db-01 was named but is not role=web; web-02 is role=web but was not
// named.
func TestTargetsIntersectAgentAndFact(t *testing.T) {

	server, _ := serve(t, `[
		{"id":"web-01","status":"online","facts":{"role":"web"}},
		{"id":"web-02","status":"online","facts":{"role":"web"}},
		{"id":"db-01","status":"online","facts":{"role":"db"}}
	]`)

	output, err := captureOutput(t, func() error {
		return cmdRun([]string{"--endpoint", server.URL, "--fact", "role=web", "--agent", "web-01", "--agent", "db-01", "--targets"})
	})
	if err != nil {
		t.Fatal(err)
	}

	if !strings.Contains(output, "web-01") {
		t.Errorf("web-01 satisfies both and should match:\n%s", output)
	}
	if strings.Contains(output, "db-01") || strings.Contains(output, "web-02") {
		t.Errorf("--agent and --fact should intersect:\n%s", output)
	}
	if !strings.Contains(output, "1 agent(s) matched") {
		t.Errorf("expected one match:\n%s", output)
	}
}
