package agent

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// One-shot `task` mode is what gives an agentless host the fleet functions an
// agent has. The contract is narrow and entirely about the seam: the same switch
// an agent runs, and an outcome the controlplane can record from one shape
// whichever transport produced it.

// runOneShotTaskCapturing runs the mode against a task file and returns the exit
// code alongside what it printed. Stdout goes to a file rather than a pipe: a
// pipe read from this goroutine would deadlock the moment an outcome outgrew the
// pipe buffer, which is a test that fails for a reason nothing to do with konfig.
//
// A decoding failure is left to the caller to assert on through the raw
// text.
func runOneShotTaskCapturing(t *testing.T, task map[string]interface{}) (int, oneShotResult, string) {

	t.Helper()

	dir := t.TempDir()

	blob, err := json.Marshal(task)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "task.json")
	if err := os.WriteFile(path, blob, 0o600); err != nil {
		t.Fatal(err)
	}

	output, err := os.Create(filepath.Join(dir, "stdout"))
	if err != nil {
		t.Fatal(err)
	}
	stdout := os.Stdout
	os.Stdout = output
	code := runOneShotTask([]string{path})
	os.Stdout = stdout
	output.Close()

	captured, err := os.ReadFile(filepath.Join(dir, "stdout"))
	if err != nil {
		t.Fatal(err)
	}

	var outcome oneShotResult
	_ = json.Unmarshal(captured, &outcome)

	return code, outcome, string(captured)
}

// `ping` is the cheapest proof that the mode routes through the same switch the
// agent's own task handler does, and it touches nothing on the host.
func TestOneShotTaskRunsTheSameSwitchAnAgentDoes(t *testing.T) {

	code, outcome, raw := runOneShotTaskCapturing(t, map[string]interface{}{
		"task_type": "ping",
		"payload":   map[string]interface{}{},
	})

	if code != 0 {
		t.Errorf("exit code = %d, want 0 (output: %s)", code, raw)
	}
	if outcome.Result != "pong" {
		t.Errorf("result = %q, want the same answer an agent gives", outcome.Result)
	}
	if outcome.Error != "" {
		t.Errorf("error = %q", outcome.Error)
	}
}

// A `file` read is the ad-hoc function with a payload, and it proves the payload
// reaches the applier rather than being dropped on the way.
func TestOneShotTaskCarriesItsPayload(t *testing.T) {

	path := filepath.Join(t.TempDir(), "motd")
	if err := os.WriteFile(path, []byte("welcome\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	code, outcome, raw := runOneShotTaskCapturing(t, map[string]interface{}{
		"task_type": "file_read",
		"payload":   map[string]interface{}{"path": path},
	})

	if code != 0 {
		t.Errorf("exit code = %d (output: %s)", code, raw)
	}
	if outcome.Result != "welcome\n" {
		t.Errorf("result = %q, want the file's content", outcome.Result)
	}
}

// A structured function's data rides the report field, the same field a converge
// report uses, so the controlplane records an agentless query exactly as it
// records an agent's.
//
// interfaces rather than uptime or disk: it reads through Go's net package,
// so the test asserts the seam on any host rather than only on one with a
// /proc.
func TestOneShotTaskReportsStructuredData(t *testing.T) {

	code, outcome, raw := runOneShotTaskCapturing(t, map[string]interface{}{
		"task_type": "query",
		"payload":   map[string]interface{}{"query": "interfaces"},
	})

	if code != 0 {
		t.Errorf("exit code = %d (output: %s)", code, raw)
	}
	if outcome.Report == nil {
		t.Errorf("a query returned no structured report: %s", raw)
	}
}

// A failure has to be readable rather than being ssh's "exited with status 1":
// the outcome is still printed, the error is in it, and the exit code says so.
func TestOneShotTaskPrintsAFailureItCanBeAskedAbout(t *testing.T) {

	code, outcome, raw := runOneShotTaskCapturing(t, map[string]interface{}{
		"task_type": "file_read",
		"payload":   map[string]interface{}{"path": "/nonexistent/konfig-test-file"},
	})

	if code != 1 {
		t.Errorf("exit code = %d, want 1 for a failed task", code)
	}
	if outcome.Error == "" {
		t.Errorf("a failed task printed no error: %s", raw)
	}
	if !strings.Contains(outcome.Error, "/nonexistent/konfig-test-file") {
		t.Errorf("the error does not name what failed: %q", outcome.Error)
	}
}

// A task type nothing serves is a failure with a name, not a silent success: a
// controlplane that grows a function the applier on a host has never heard of
// has to hear about it.
func TestOneShotTaskRefusesAnUnknownType(t *testing.T) {

	code, outcome, raw := runOneShotTaskCapturing(t, map[string]interface{}{
		"task_type": "reboot-the-datacentre",
		"payload":   map[string]interface{}{},
	})

	if code != 1 {
		t.Errorf("exit code = %d, want 1 (output: %s)", code, raw)
	}
	if !strings.Contains(outcome.Error, "reboot-the-datacentre") {
		t.Errorf("the error does not name the unknown type: %q", outcome.Error)
	}
}
