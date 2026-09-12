package agent

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
)

// One-shot mode lets the agent binary do one thing and exit, with no NATS
// connection. The controlplane uses it as the agentless applier: it copies this
// binary to an ssh_host and runs `konfig-agent apply` or `konfig-agent task`, so
// an agentless host reuses the exact code an agent runs rather than a second
// implementation of it that can disagree.

// runApply reads a state-run payload ({"state": ..., "test": ...}) from --state
// or stdin, converges it, and prints the report. Sources must already be inlined
// (there is no file store to fetch from over ssh). Exit 0 on success, 1 on a
// converge failure or bad input.
func runApply(args []string) int {

	path := ""
	if len(args) > 0 {
		path = args[0]
	}

	var data []byte
	var err error
	if path == "" || path == "-" {
		data, err = io.ReadAll(os.Stdin)
	} else {
		data, err = os.ReadFile(path)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "reading state:", err)
		return 1
	}

	// Passed through as the bytes that were read, for the same reason the
	// dispatched path does: applyState hashes what it was given, and a decode
	// and re-encode in between would make the ssh converge's hash disagree with
	// the agent's for identical state.
	if !json.Valid(data) {
		fmt.Fprintln(os.Stderr, "decoding state: not valid json")
		return 1
	}

	report, err := applyState(data)
	if report.Text != "" {
		fmt.Println(report.Text)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

// runFacts prints the host's facts as JSON, so the controlplane can enrich an
// ssh_host's operator-declared facts with what the host actually reports (os,
// arch, distro, package manager) on first connect.
func runFacts() int {
	if err := json.NewEncoder(os.Stdout).Encode(collectFacts()); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	return 0
}

// oneShotResult is what `konfig-agent task` prints: the same three fields an
// agent publishes back over NATS (result, error, report), so an agentless task
// and an agent's task are recorded by the controlplane from one shape.
type oneShotResult struct {
	Result string `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
	Report any    `json:"report,omitempty"`
}

// runOneShotTask reads a task ({"task_type": ..., "payload": ...}) from a file
// or stdin, runs it, and prints the outcome as JSON.
//
// It is the ad-hoc half of what the agentless transport was missing. `ping` and
// `command` over ssh need nothing on the host, so they never came through here -
// but `package`, `service`, `file` and `query` are the agent's own resource code,
// and reimplementing them as shell one-liners over ssh would be a second
// definition of what "the package is present" means. The binary is already
// pushed for converge; running one task with it is dispatch plumbing.
//
// A failed task still prints its report and exits 1: the two travel together for
// the same reason they do over NATS - a converge where nine resources changed and
// one failed has a failure *and* a detail, and putting the detail in the error is
// how the detail ends up with no home.
//
// A result that cannot be encoded must not be silently reported as an empty
// success: the caller reads this to decide whether the host did the thing.
// Anything the task registered to happen after its result was reported has
// to happen before this process exits, or it never happens at all. `reboot`
// is the case: it answers first and goes down second, and in one-shot mode
// - which is how an ssh_host is reached - the answer *is* the exit. Without
// this, every agentless reboot reported "rebooting" and every host stayed
// up. Anything a deferred action reported goes to stderr, which is the only
// place left: the result has already been written, and it had to be,
// because over ssh a reboot that worked is a dropped connection and the
// message has to have arrived before the floor goes. See the note in
// reboot.go about what `reboot` reports and what it does not.
func runOneShotTask(args []string) int {

	data, err := readOneShotInput(args)
	if err != nil {
		fmt.Fprintln(os.Stderr, "reading task:", err)
		return 1
	}

	var envelope struct {
		TaskType string          `json:"task_type"`
		Payload  json.RawMessage `json:"payload"`
	}
	if err := json.Unmarshal(data, &envelope); err != nil {
		fmt.Fprintln(os.Stderr, "decoding task:", err)
		return 1
	}
	if len(envelope.Payload) == 0 {
		envelope.Payload = json.RawMessage(`{}`)
	}

	result, report, taskErr := executeTaskType(envelope.TaskType, envelope.Payload)

	outcome := oneShotResult{Result: result, Report: report}
	if taskErr != nil {
		outcome.Error = taskErr.Error()
	}

	if err := json.NewEncoder(os.Stdout).Encode(outcome); err != nil {
		fmt.Fprintln(os.Stderr, "encoding the result:", err)
		return 1
	}

	for _, err := range deferredActions.wait() {
		fmt.Fprintln(os.Stderr, "a deferred action failed:", err)
		taskErr = err
	}

	if taskErr != nil {
		return 1
	}
	return 0
}

// readOneShotInput reads the payload from the named file, or stdin when the name
// is absent or "-".
func readOneShotInput(args []string) ([]byte, error) {

	path := ""
	if len(args) > 0 {
		path = args[0]
	}
	if path == "" || path == "-" {
		return io.ReadAll(os.Stdin)
	}
	return os.ReadFile(path)
}
