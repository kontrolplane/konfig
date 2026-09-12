package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The bound is the point of the whole exec pass, so it is asserted: a command that
// never returns used to hold the agent's single task goroutine for the life of the
// process, with the agent still heartbeating as though it were idle.
//
// The message has to say why, and how to change it: exec on its own reports
// "signal: killed", which reads like the command crashed.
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

// The deadline has to reach what the command *started*, not only the command.
//
// This is the failure CI saw and a development mac hid: `sh -c "sleep 30"` execs
// directly on darwin, so killing the shell killed the sleep, while on linux the
// shell forks and the grandchild survives holding the pipes open - so the wait
// ran the full WaitDelay (1s deadline + 10s = the 11s CI reported) and, far
// worse, the work konfig had just declared timed out was still running on the
// host.
//
// The `exec sleep` guard forces the fork on every platform, so this fails
// everywhere if the process group handling is lost rather than only on linux.
// The shell spawns a background writer and then blocks, so it outlives its own
// kill only if the child is in the same group: if the group is killed, the
// writer dies before it ever creates the marker. Returning at the deadline
// rather than at the WaitDelay is the observable half, since a surviving
// grandchild holds stdout open and stalls the wait; the marker's absence is the
// substantive half, that the work actually stopped.
func TestATimedOutCommandKillsWhatItStarted(t *testing.T) {

	t.Setenv(commandTimeoutEnv, "1")

	marker := filepath.Join(t.TempDir(), "still-running")

	start := time.Now()
	err := runCommand("sh", "-c", "(sleep 2; touch "+marker+") & sleep 30")
	elapsed := time.Since(start)

	if err == nil {
		t.Fatal("a command that outlives its deadline should fail")
	}

	if elapsed > 5*time.Second {
		t.Errorf("took %s: the wait blocked past the deadline, so something the command started survived it", elapsed)
	}

	time.Sleep(3 * time.Second)
	if _, err := os.Stat(marker); err == nil {
		t.Error("a child of the timed-out command kept running and completed its work")
	}
}

// Command output is bounded, and the bound keeps the end.
//
// Unbounded, `konfig run command 'cat /var/log/syslog'` built the whole file in
// a process budgeted at ten megabytes and then failed to publish it over a bus
// limited to one - so the task's result silently never arrived and the host was
// swept as timed out for having too much to say.
func TestCommandOutputIsBounded(t *testing.T) {

	buffer := &boundedBuffer{limit: 64}

	for i := 0; i < 100; i++ {
		if _, err := buffer.Write([]byte("0123456789")); err != nil {
			t.Fatal(err)
		}
	}

	kept := buffer.Bytes()
	if len(kept) > 64+128 {
		t.Errorf("kept %d bytes for a 64 byte limit: the notice should be the only thing over it", len(kept))
	}
	if !strings.Contains(string(kept), "truncated") {
		t.Error("a truncated result does not say so, so a partial log reads as a whole one")
	}
	if !strings.HasSuffix(string(kept), "0123456789") {
		t.Errorf("the tail was dropped: %q", string(kept))
	}
}

// A single write larger than the whole limit is the case a naive ring gets
// wrong - one `cat` of a big file is exactly that.
func TestBoundedBufferHandlesAWriteLargerThanItself(t *testing.T) {

	buffer := &boundedBuffer{limit: 16}

	large := strings.Repeat("a", 1000) + "TAIL"
	if _, err := buffer.Write([]byte(large)); err != nil {
		t.Fatal(err)
	}

	kept := buffer.Bytes()
	if !strings.HasSuffix(string(kept), "TAIL") {
		t.Errorf("the end of an oversized write was lost: %q", string(kept))
	}
}

// Output under the limit must come back untouched, with no notice attached -
// which is every command a converge actually runs.
func TestBoundedBufferLeavesSmallOutputAlone(t *testing.T) {

	buffer := &boundedBuffer{limit: 1024}
	if _, err := buffer.Write([]byte("all good\n")); err != nil {
		t.Fatal(err)
	}

	if got := string(buffer.Bytes()); got != "all good\n" {
		t.Errorf("output = %q, want it unchanged", got)
	}
}

// Output that exactly fills the limit is not truncated, and must not claim to
// be: a reader told the log was cut short goes looking for a part that does not
// exist.
func TestBoundedBufferDoesNotCryTruncationOnAnExactFit(t *testing.T) {

	buffer := &boundedBuffer{limit: 10}
	if _, err := buffer.Write([]byte("0123456789")); err != nil {
		t.Fatal(err)
	}

	if got := string(buffer.Bytes()); got != "0123456789" {
		t.Errorf("output = %q, want it unchanged and unannotated", got)
	}
}

// One byte over, and it is truncated and says so.
func TestBoundedBufferReportsAnActualTruncation(t *testing.T) {

	buffer := &boundedBuffer{limit: 10}
	if _, err := buffer.Write([]byte("x0123456789")); err != nil {
		t.Fatal(err)
	}

	if got := string(buffer.Bytes()); !strings.Contains(got, "truncated") {
		t.Errorf("output = %q, want a truncation notice", got)
	}
}
