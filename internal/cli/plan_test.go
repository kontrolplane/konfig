package cli

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// The exit code is the whole point of `konfig plan` in CI, and it reports a
// finding rather than a failure: `konfig test` exits 1 because the dry run
// failed, while plan exits 4 because the ref would change something - an
// expected outcome a human should read before merging, not an error. Getting
// this backwards would make every pull request pass.
func TestPlanExitsNonZeroWhenTheRefWouldChangeSomething(t *testing.T) {

	server := planServer(t, planReport{
		Ref: "my-branch", Sha: "abc1234def", Matched: 3, Changed: 1,
		Agents: []planAgent{{
			AgentId: "web-01",
			Changes: []planResource{{Id: "file.nginx_conf", Action: "changed"}},
		}},
	})
	defer server.Close()

	err := runPlan(t, server.URL, "--ref", "my-branch")
	if err == nil {
		t.Fatal("a ref that would change something exited 0, so a CI gate would never fire")
	}
	// 4, distinct from 1: "the plan ran and found drift" and "the controlplane
	// never produced a plan" are different answers, and while they shared a code
	// the repository's own CI action had to grep printPlan's headline out of the
	// report to tell them apart - a gate whose correctness depended on a format
	// string.
	if code := exitCodeFor(err); code != exitDifference {
		t.Errorf("exit code %d, want %d", code, exitDifference)
	}
}

// The other half of the same contract: a controlplane that cannot produce a
// plan must not look like drift, and must never look like "nothing would
// change" - which is the one answer a gate must never invent.
func TestPlanDistinguishesABrokenControlplaneFromDrift(t *testing.T) {

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprint(w, `{"error":"this organisation has no git source"}`)
	}))
	defer server.Close()

	err := runPlan(t, server.URL, "--ref", "my-branch")
	if err == nil {
		t.Fatal("a controlplane with no git source reported a clean plan")
	}
	if code := exitCodeFor(err); code == exitDifference {
		t.Error("a failed request was reported as a found difference")
	}
	if code := exitCodeFor(err); code != exitFailed {
		t.Errorf("exit code %d, want %d", code, exitFailed)
	}
}

// And the converse: a ref that changes nothing must exit 0, or every pull
// request fails and the gate gets removed.
func TestPlanExitsZeroWhenNothingWouldChange(t *testing.T) {

	server := planServer(t, planReport{Ref: "main", Sha: "abc1234def", Matched: 3})
	defer server.Close()

	if err := runPlan(t, server.URL, "--ref", "main"); err != nil {
		t.Fatalf("a no-op ref did not exit 0: %v", err)
	}
}

// --exit-zero reports without gating, for the repo that wants the plan in its
// pull request comments before it wants it blocking merges.
func TestPlanExitZeroFlagSuppressesTheGate(t *testing.T) {

	server := planServer(t, planReport{
		Ref: "my-branch", Matched: 1, Changed: 1,
		Agents: []planAgent{{AgentId: "web-01", Changes: []planResource{{Id: "package.nginx", Action: "added"}}}},
	})
	defer server.Close()

	if err := runPlan(t, server.URL, "--ref", "my-branch", "--exit-zero"); err != nil {
		t.Fatalf("--exit-zero still gated: %v", err)
	}
}

// A ref is required rather than defaulted to the tracked branch: planning the
// wrong ref silently is worse than being asked which one.
func TestPlanRequiresARef(t *testing.T) {

	err := cmdPlan([]string{"--endpoint", "http://127.0.0.1:1"})
	if err == nil {
		t.Fatal("plan ran with no ref")
	}
	if code := exitCodeFor(err); code != exitUsage {
		t.Errorf("a missing ref exited %d, want the usage code %d", code, exitUsage)
	}
}

// An agent with no baseline is not a change, and must not be counted as one by
// the gate - otherwise enrolling a host fails every open pull request until it
// converges.
func TestNoBaselineIsNotCountedAsAChange(t *testing.T) {

	server := planServer(t, planReport{
		Ref: "main", Matched: 2, Changed: 0,
		Agents: []planAgent{{AgentId: "fresh-01", Error: "never converged, so there is no baseline to compare this ref against"}},
	})
	defer server.Close()

	if err := runPlan(t, server.URL, "--ref", "main"); err != nil {
		t.Fatalf("an unconverged agent gated the merge: %v", err)
	}
}

// The marker is what makes a long plan scannable: the shape reads before the
// words do, the way a diff's does.
func TestPlanMarkers(t *testing.T) {
	for action, want := range map[string]string{"added": "+", "removed": "-", "changed": "~"} {
		if got := planMarker(action); got != want {
			t.Errorf("planMarker(%q) = %q, want %q", action, got, want)
		}
	}
}

// planServer stands in for the controlplane, asserting the request shape on the
// way through: a plan is a POST carrying the ref, and nothing else.
func planServer(t *testing.T, report planReport) *httptest.Server {
	t.Helper()

	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/plan" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		}
		var body map[string]string
		json.NewDecoder(r.Body).Decode(&body)
		if body["ref"] == "" {
			t.Error("the request carried no ref")
		}
		json.NewEncoder(w).Encode(report)
	}))
}

// runPlan runs the command against a stub controlplane with its output
// swallowed, so a test's failure output is its assertions rather than a plan.
func runPlan(t *testing.T, endpoint string, args ...string) error {
	t.Helper()

	devnull, err := os.Open(os.DevNull)
	if err != nil {
		t.Fatal(err)
	}
	defer devnull.Close()

	stdout, stderr := os.Stdout, os.Stderr
	os.Stdout, os.Stderr = devnull, devnull
	defer func() { os.Stdout, os.Stderr = stdout, stderr }()

	return cmdPlan(append([]string{"--endpoint", endpoint, "--token", "test"}, args...))
}

// A plan of a large fleet is read in a terminal, so the rendering is checked
// rather than assumed: the headline carries the counts, and each agent's
// changes carry their marker.
//
// The sha is abbreviated: a full one pushes the counts off a narrow
// terminal and nobody reads forty characters of hex.
func TestPlanRendering(t *testing.T) {

	output := capture(t, func() {
		printPlan(planReport{
			Ref: "my-branch", Sha: "abc1234def5678", Matched: 4, Changed: 1,
			Agents: []planAgent{{
				AgentId:   "web-01",
				Unchanged: 12,
				Changes: []planResource{
					{Id: "package.nginx", Action: "added"},
					{Id: "service.retired", Action: "removed"},
				},
			}},
		})
	})

	for _, want := range []string{
		"plan for my-branch (abc1234): 1 of 4 agent(s) would change",
		"web-01:",
		"+ package.nginx",
		"- service.retired",
		"(12 unchanged)",
	} {
		if !strings.Contains(output, want) {
			t.Errorf("missing %q in:\n%s", want, output)
		}
	}

	if strings.Contains(output, "abc1234def5678") {
		t.Errorf("the sha was not abbreviated:\n%s", output)
	}
}

// capture runs f with stdout redirected and returns what it printed.
func capture(t *testing.T, f func()) string {
	t.Helper()

	read, write, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}

	stdout := os.Stdout
	os.Stdout = write
	f()
	os.Stdout = stdout
	write.Close()

	out, err := io.ReadAll(read)
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}
