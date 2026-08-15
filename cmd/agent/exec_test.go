package main

import (
	"os"
	"strings"
	"testing"
	"time"
)

// The bound is the point of the whole exec pass, so it is asserted: a command that
// never returns used to hold the agent's single task goroutine for the life of the
// process, with the agent still heartbeating as though it were idle.
func TestRunCommandTimesOut(t *testing.T) {

	t.Setenv(commandTimeoutEnv, "1")

	start := time.Now()
	err := runCommand("sh", "-c", "sleep 30")
	elapsed := time.Since(start)

	if err == nil {
		t.Fatal("a command that outlives its deadline should fail")
	}
	if elapsed > 10*time.Second {
		t.Errorf("took %s, want the command killed at its deadline", elapsed)
	}
	// The message has to say why, and how to change it: exec on its own reports
	// "signal: killed", which reads like the command crashed.
	if !strings.Contains(err.Error(), "timed out") || !strings.Contains(err.Error(), commandTimeoutEnv) {
		t.Errorf("error = %q, want a timeout naming %s", err, commandTimeoutEnv)
	}
}

// A probe has its own, much shorter bound, and does not read the environment: a
// host that cannot answer `is-active` in half a minute is a symptom to report.
func TestProbeTimeoutIsShorterThanWork(t *testing.T) {

	if probeTimeout >= defaultCommandTimeout {
		t.Errorf("probeTimeout %s should be well under the work timeout %s", probeTimeout, defaultCommandTimeout)
	}

	start := time.Now()
	if ok := probeSucceeds("sh", "-c", "exit 0"); !ok {
		t.Error("a probe that exits 0 should succeed")
	}
	if ok := probeSucceeds("sh", "-c", "exit 1"); ok {
		t.Error("a probe that exits 1 should not succeed")
	}
	if time.Since(start) > probeTimeout {
		t.Error("the probes took longer than their own bound")
	}
}

// probeOutput returns stdout only: every caller parses what comes back, and a
// warning on stderr folded into a version string would be compared as data.
func TestProbeOutputIsStdoutOnly(t *testing.T) {

	output, err := probeOutput("sh", "-c", "echo out; echo err 1>&2")
	if err != nil {
		t.Fatalf("probe: %v", err)
	}
	if strings.TrimSpace(string(output)) != "out" {
		t.Errorf("output = %q, want stdout only", output)
	}
}

// The env override is read per call, in seconds, and a value that makes no sense
// falls back to the default rather than leaving a command unbounded.
func TestCommandTimeoutFromEnvironment(t *testing.T) {

	cases := map[string]time.Duration{
		"":       defaultCommandTimeout,
		"  ":     defaultCommandTimeout,
		"0":      defaultCommandTimeout,
		"-5":     defaultCommandTimeout,
		"banana": defaultCommandTimeout,
		"30":     30 * time.Second,
		" 90 ":   90 * time.Second,
	}

	for value, want := range cases {
		if value == "" {
			os.Unsetenv(commandTimeoutEnv)
		} else {
			t.Setenv(commandTimeoutEnv, value)
		}
		if got := commandTimeout(); got != want {
			t.Errorf("%s=%q gives %s, want %s", commandTimeoutEnv, value, got, want)
		}
	}
}
