package agent

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
)

// One-shot mode lets the agent binary converge a single pushed state and exit,
// with no NATS connection. The controlplane uses it as the agentless applier:
// it copies this binary to an ssh_host and runs `konfig-agent apply`, so ssh
// converge reuses the exact resource appliers an agent runs, no separate code.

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

	var payload map[string]interface{}
	if err := json.Unmarshal(data, &payload); err != nil {
		fmt.Fprintln(os.Stderr, "decoding state:", err)
		return 1
	}

	report, err := applyState(payload)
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
