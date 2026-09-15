package agent

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The reason the namespace is reserved rather than overlaid.
//
// probeFacts sets four keys unconditionally and every other built-in behind an
// `if`, so a host that cannot answer a probe emits no key for it - and an absent
// key overlays nothing. The old guarantee therefore held only where konfig
// happened to succeed, which is precisely the opposite of where it was needed:
// on the host with no /etc/os-release, `distro = "ubuntu"` was reported as
// though konfig had probed it, and a selector on the distro matched a host that
// had merely claimed to be one.
func TestAFactKonfigCouldNotProbeIsStillReserved(t *testing.T) {

	// `distro` is the case: conditional in probeFacts, and a fact profiles
	// routinely select on.
	facts := admissibleFacts(map[string]string{
		"distro": "ubuntu",
		"kernel": "9.9.9",
		"ip":     "10.0.0.1",
		"rack":   "b12",
	})

	for _, name := range []string{"distro", "kernel", "ip"} {
		if _, present := facts[name]; present {
			t.Errorf("a custom fact claimed the reserved name %q", name)
		}
	}
	if facts["rack"] != "b12" {
		t.Errorf("a fact of the operator's own was dropped: %v", facts)
	}
}

// The render context overlays facts on top of agent_id and name, so these two
// share the namespace even though nothing probes them: a custom `agent_id`
// changed what ${agent_id} resolved to in every document rendered for the host.
func TestTheRenderContextsOwnNamesAreReserved(t *testing.T) {

	facts := admissibleFacts(map[string]string{"agent_id": "web-01", "name": "elsewhere"})

	if len(facts) != 0 {
		t.Errorf("a custom fact reached the render context's namespace: %v", facts)
	}
}

// Every name probeFacts can emit has to be in the set, or the hole reopens for
// whichever one was forgotten. Checked against the function rather than a list,
// so a probe added later fails here instead of silently becoming spoofable.
func TestEveryProbedFactNameIsReserved(t *testing.T) {

	for name := range probeFacts() {
		if !reservedFactNames[name] {
			t.Errorf("probeFacts reports %q, which reservedFactNames does not cover", name)
		}
	}
}

// Facts ride every heartbeat, so an unbounded fact map is an unbounded
// heartbeat - and past the bus's max_payload the agent falls back to an error
// payload carrying no token, which the controlplane rejects as a bad
// credential. A runaway script took the host offline and it was logged as an
// authentication problem.
func TestOperatorFactsAreBounded(t *testing.T) {

	facts := admissibleFacts(map[string]string{
		strings.Repeat("k", maximumFactKeyLength+1): "fine",
		"oversized": strings.Repeat("v", maximumFactValueLength+1),
		"has space": "unmatchable",
		"rack":      "b12",
	})

	if len(facts) != 1 || facts["rack"] != "b12" {
		t.Errorf("the bounds admitted something they should not have: %v", facts)
	}
}

// At the cap, which facts survive must not depend on Go's map iteration order:
// a host reporting a different subset on every heartbeat is a host whose facts
// change on every heartbeat, and every heartbeat then looks like a change.
func TestTheFactCapIsDeterministic(t *testing.T) {

	oversized := map[string]string{}
	for i := 0; i < maximumOperatorFacts*2; i++ {
		oversized["fact"+strings.Repeat("0", 4-len(itoa(i)))+itoa(i)] = "value"
	}

	first := admissibleFacts(oversized)
	second := admissibleFacts(oversized)

	if len(first) != maximumOperatorFacts {
		t.Fatalf("the cap admitted %d facts, want %d", len(first), maximumOperatorFacts)
	}
	for name := range first {
		if _, present := second[name]; !present {
			t.Fatalf("the surviving set is not stable across collections: %q appeared in one and not the other", name)
		}
	}
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	digits := ""
	for ; i > 0; i /= 10 {
		digits = string(rune('0'+i%10)) + digits
	}
	return digits
}

// The availability bug this cache exists to prevent.
//
// collectFacts is called synchronously on the heartbeat goroutine, each script
// is bounded by the 30-second probe deadline, and the controlplane marks an
// agent offline after types.AgentOfflineAfter without a beat. So one slow script delayed the
// beat past the threshold, and because the TTL is shorter than the threshold the
// agent then cycled online, offline, online forever - a live process reported
// dead. get must return without waiting for the walk.
func TestTheFactsDirectoryDoesNotBlockTheHeartbeat(t *testing.T) {

	running := make(chan struct{})
	release := make(chan struct{})

	cache := &operatorFactsCache{collect: func() map[string]string {
		close(running)
		<-release
		return map[string]string{"rack": "b12"}
	}}

	returned := make(chan time.Duration, 1)
	go func() {
		start := time.Now()
		cache.get()
		returned <- time.Since(start)
	}()

	select {
	case took := <-returned:
		if took > time.Second {
			t.Errorf("get waited %v for the directory walk", took)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("get blocked on a facts.d script, which is what makes a healthy agent flap offline")
	}

	<-running
	close(release)

	// And the fact does arrive, one refresh behind.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if cache.get()["rack"] == "b12" {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Error("the refreshed facts never became visible")
}

// Whatever can write into facts.d chooses what root runs on this host every
// twenty-five seconds. The packaged installers set /etc/konfig to 0700, which is
// the only reason this was ever safe - and `chmod 0755 facts.d`, the obvious
// move when a non-root process needs to drop a fact in, silently turned the
// feature into local privilege escalation.
func TestAWorldWritableFactsScriptIsNotRun(t *testing.T) {

	directory := t.TempDir()
	previous := factsDirPathForTest(directory)
	t.Cleanup(func() { factsDirPathForTest(previous) })

	loose := filepath.Join(directory, "10-loose")
	if err := os.WriteFile(loose, []byte("#!/bin/sh\necho owned=yes\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Explicitly, because the umask applies to WriteFile's mode and the whole
	// point of this test is the bit the umask would have cleared.
	if err := os.Chmod(loose, 0o777); err != nil {
		t.Fatal(err)
	}
	tight := filepath.Join(directory, "20-tight")
	if err := os.WriteFile(tight, []byte("#!/bin/sh\necho rack=b12\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	facts := factsFromDirectory()

	if _, present := facts["owned"]; present {
		t.Error("a world-writable facts.d script was executed as root")
	}
	if facts["rack"] != "b12" {
		t.Errorf("a correctly-moded script was skipped alongside it: %v", facts)
	}
}

func TestAWorldWritableFactsDirectoryIsNotWalked(t *testing.T) {

	directory := t.TempDir()
	if err := os.Chmod(directory, 0o777); err != nil {
		t.Fatal(err)
	}
	previous := factsDirPathForTest(directory)
	t.Cleanup(func() { factsDirPathForTest(previous) })

	script := filepath.Join(directory, "10-rack")
	if err := os.WriteFile(script, []byte("#!/bin/sh\necho rack=b12\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	if len(factsFromDirectory()) != 0 {
		t.Error("facts.d was walked despite being writable by anyone on the host")
	}
}
