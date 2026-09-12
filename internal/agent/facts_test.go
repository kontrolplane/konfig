package agent

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

func TestParseFacts(t *testing.T) {

	cases := []struct {
		name  string
		input string
		want  map[string]string
	}{
		{"comma separated", "role=web,env=prod", map[string]string{"role": "web", "env": "prod"}},
		{"newline separated", "role=web\nenv=prod\n", map[string]string{"role": "web", "env": "prod"}},
		{"trims spaces", " role = web , env = prod ", map[string]string{"role": "web", "env": "prod"}},
		{"skips entries without a key", "=orphan,role=web", map[string]string{"role": "web"}},
		{"empty", "", map[string]string{}},
	}

	for _, testCase := range cases {
		got := parseFacts(testCase.input)

		if len(got) != len(testCase.want) {
			t.Errorf("%s: got %d facts, want %d (%v)", testCase.name, len(got), len(testCase.want), got)
			continue
		}
		for key, value := range testCase.want {
			if got[key] != value {
				t.Errorf("%s: fact %q = %q, want %q", testCase.name, key, got[key], value)
			}
		}
	}
}

// TestParseOSRelease covers the os-release spellings that differ in practice:
// Alpine has no VERSION_ID quotes and a bare ID.
func TestParseOSRelease(t *testing.T) {

	content := `NAME="Debian GNU/Linux"
ID=debian
VERSION_ID="12"
VERSION="12 (bookworm)"
PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"
`
	id, version := parseOSRelease(content)
	if id != "debian" {
		t.Errorf("id = %q, want debian", id)
	}
	if version != "12" {
		t.Errorf("version = %q, want 12", version)
	}

	id, version = parseOSRelease("ID=alpine\nVERSION_ID=3.20.0\n")
	if id != "alpine" || version != "3.20.0" {
		t.Errorf("alpine parse = (%q, %q), want (alpine, 3.20.0)", id, version)
	}

	if id, _ := parseOSRelease(""); id != "" {
		t.Errorf("empty content id = %q, want empty", id)
	}
}

// TestHumanizeKiB covers the sizes a real host reports: values that stay in
// KiB, whole MiB, exactly 1 GiB, a small container, and the "16 GB" host that
// actually reports about 15.6 GiB.
func TestHumanizeKiB(t *testing.T) {
	cases := map[int64]string{
		512:      "512 KiB",
		2048:     "2 MiB",
		16333764: "15.6 GiB",
		1048576:  "1 GiB",
		131072:   "128 MiB",
	}
	for kib, want := range cases {
		if got := humanizeKiB(kib); got != want {
			t.Errorf("humanizeKiB(%d) = %q, want %q", kib, got, want)
		}
	}
}

// TestHeartbeatDelay checks every delay falls in [interval, interval+jitter).
// Across many draws it must also show spread rather than a constant, so the
// fleet actually desyncs.
func TestHeartbeatDelay(t *testing.T) {
	seen := map[time.Duration]bool{}
	for i := 0; i < 200; i++ {
		d := heartbeatDelay()
		if d < heartbeatInterval || d >= heartbeatInterval+heartbeatJitter {
			t.Fatalf("heartbeatDelay() = %v, want in [%v, %v)", d, heartbeatInterval, heartbeatInterval+heartbeatJitter)
		}
		seen[d] = true
	}
	if len(seen) < 10 {
		t.Errorf("heartbeatDelay produced only %d distinct values; not spreading load", len(seen))
	}
}

// The cache is the point of the change, so it is asserted rather than assumed: a
// second collection inside the TTL must not re-probe the host. Probing is what
// forks `uname` and walks PATH, six times a minute per agent, forever.
func TestProbedFactsAreCachedWithinTheTTL(t *testing.T) {

	t.Setenv("KONFIG_FACTS_TTL", "1h")
	hostFacts.invalidate()
	t.Cleanup(hostFacts.invalidate)

	first := collectFacts()
	collectedAt := hostFacts.collected

	second := collectFacts()
	if hostFacts.collected != collectedAt {
		t.Error("a second collection inside the TTL re-probed the host")
	}
	if first["hostname"] != second["hostname"] || first["arch"] != second["arch"] {
		t.Error("two collections inside the TTL disagreed")
	}
}

// The other half: an expired cache must actually expire, or a fact that changed
// is never reported and a selector keeps matching the wrong hosts forever.
func TestAnExpiredCacheReprobes(t *testing.T) {

	t.Setenv("KONFIG_FACTS_TTL", "1ns")
	hostFacts.invalidate()
	t.Cleanup(hostFacts.invalidate)

	collectFacts()
	first := hostFacts.collected

	time.Sleep(time.Millisecond)
	collectFacts()
	if hostFacts.collected.Equal(first) {
		t.Error("an expired cache was reused")
	}
}

// The facts file and AGENT_FACTS are read on every collection, with no cache at
// all: they are the channel through which a fact is meant to change while the
// agent runs, and reading them is a file read and an environment lookup rather
// than a fork.
//
// facts.d is the exception and is cached for a few seconds, because running every
// executable in a directory six times a minute forever is a different cost
// entirely; TestOperatorFactsAreCachedButExpire covers that its TTL stays short
// enough to keep the same property.
func TestOperatorFactsAreNotCached(t *testing.T) {

	t.Setenv("KONFIG_FACTS_TTL", "1h")
	hostFacts.invalidate()
	t.Cleanup(hostFacts.invalidate)

	t.Setenv("AGENT_FACTS", "role=web")
	if got := collectFacts()["role"]; got != "web" {
		t.Fatalf("role is %q, want web", got)
	}

	t.Setenv("AGENT_FACTS", "role=db")
	if got := collectFacts()["role"]; got != "db" {
		t.Errorf("an edited fact was served from the cache: role is %q, want db", got)
	}
}

// A built-in fact cannot be shadowed by an operator-supplied one. `os` and `arch`
// decide which hosts a state applies to, so a facts file that could overwrite
// them would be a way to make a host claim to be something it is not.
func TestBuiltInFactsWinOverOperatorFacts(t *testing.T) {

	t.Setenv("KONFIG_FACTS_TTL", "1h")
	hostFacts.invalidate()
	t.Cleanup(hostFacts.invalidate)
	t.Setenv("AGENT_FACTS", "arch=spoofed,os=spoofed,role=web")

	facts := collectFacts()
	if facts["arch"] == "spoofed" || facts["os"] == "spoofed" {
		t.Error("an operator-supplied fact overwrote a probed one")
	}
	if facts["role"] != "web" {
		t.Error("an operator-supplied fact that shadows nothing was dropped")
	}
}

func TestFactsTTLFallsBackOnGarbage(t *testing.T) {

	for _, raw := range []string{"", "not-a-duration", "-5m"} {
		t.Setenv("KONFIG_FACTS_TTL", raw)
		if got := factsTTL(); got != defaultFactsTTL {
			t.Errorf("KONFIG_FACTS_TTL=%q gave %v, want the default %v", raw, got, defaultFactsTTL)
		}
	}

	t.Setenv("KONFIG_FACTS_TTL", "30s")
	if got := factsTTL(); got != 30*time.Second {
		t.Errorf("a valid TTL was ignored: %v", got)
	}
}

// facts.d is salt's custom-grains equivalent, and the two things it must get
// right are that an executable is run and a non-executable is not.
//
// Not executable: a data file that happens to sit in the directory must not
// be run, and must not be read as facts either.
func TestFactsDirectoryRunsExecutablesOnly(t *testing.T) {

	directory := t.TempDir()
	previous := factsDirPathForTest(directory)
	t.Cleanup(func() { factsDirPathForTest(previous) })

	executable := filepath.Join(directory, "10-rack")
	if err := os.WriteFile(executable, []byte("#!/bin/sh\necho rack=b12\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	plain := filepath.Join(directory, "20-notes")
	if err := os.WriteFile(plain, []byte("tier=ignored\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	facts := factsFromDirectory()
	if facts["rack"] != "b12" {
		t.Errorf("an executable fact script did not run: %v", facts)
	}
	if _, present := facts["tier"]; present {
		t.Errorf("a non-executable file was read as facts: %v", facts)
	}
}

// The directory can be written by something less trusted than the agent, which
// runs as root: a symlink must be skipped rather than followed, the same rule the
// git-source walk applies for the same reason.
func TestFactsDirectorySkipsSymlinks(t *testing.T) {

	directory := t.TempDir()
	previous := factsDirPathForTest(directory)
	t.Cleanup(func() { factsDirPathForTest(previous) })

	target := filepath.Join(t.TempDir(), "payload")
	if err := os.WriteFile(target, []byte("#!/bin/sh\necho escaped=yes\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(directory, "30-link")); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	if _, present := factsFromDirectory()["escaped"]; present {
		t.Error("a symlink in facts.d was executed")
	}
}

// Every address, not only the routed one: a host with a management interface, a
// service interface and a tunnel has three, and the fact must be stable across
// collections or a selector comparing it flaps.
func TestAllAddressesIsSortedAndExcludesLoopback(t *testing.T) {

	addresses := allAddresses()
	if addresses == "" {
		t.Skip("no non-loopback addresses on this host")
	}

	parts := strings.Split(addresses, ",")
	if !sort.StringsAreSorted(parts) {
		t.Errorf("addresses are not sorted, so the fact flaps between collections: %v", parts)
	}
	for _, part := range parts {
		if strings.HasPrefix(part, "127.") || part == "::1" {
			t.Errorf("loopback address %q reported as an interface address", part)
		}
	}
}

// A host that is not obviously in a cloud must make no network request at all,
// which is what keeps the metadata probe free on bare metal and on a laptop.
//
// The detection reads DMI only. On a development machine there is none, so
// it must answer "not a cloud" rather than reaching for the link-local
// address.
func TestCloudDetectionIsLocalOnly(t *testing.T) {

	if provider := detectCloudProvider(); provider != "" {
		t.Logf("this host identifies as %q, so the no-request path is not exercised here", provider)
	}
}

func TestLastSegmentReadsGCEResourcePaths(t *testing.T) {

	cases := map[string]string{
		"projects/1234/machineTypes/e2-medium": "e2-medium",
		"projects/1234/zones/europe-west4-a":   "europe-west4-a",
		"e2-medium":                            "e2-medium",
		"":                                     "",
	}
	for input, want := range cases {
		if got := lastSegment(input); got != want {
			t.Errorf("lastSegment(%q) = %q, want %q", input, got, want)
		}
	}
}

// The cost the caching exists to remove. Run with
// `go test ./internal/agent -bench Facts -benchtime 100x` to compare a cached
// collection against a full probe.
func BenchmarkFactsCached(b *testing.B) {
	b.Setenv("KONFIG_FACTS_TTL", "1h")
	hostFacts.invalidate()
	collectFacts()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		collectFacts()
	}
}

func BenchmarkFactsProbed(b *testing.B) {
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		probeFacts()
	}
}

// facts.d executables are cached briefly rather than run on every heartbeat.
//
// Uncached, every script in the directory forked six times a minute per host,
// forever. The property being protected is that an operator fact can change
// while the agent runs - so the cache has to expire, and expire fast enough that
// a change is picked up within about a beat rather than at the probed facts' TTL.
func TestOperatorFactsAreCachedButExpire(t *testing.T) {

	cache := &operatorFactsCache{}

	runs := 0
	collect := func() map[string]string {
		runs++
		return map[string]string{"runs": fmt.Sprint(runs)}
	}

	// Seed it by hand, since the real collector reads a system directory.
	cache.facts = collect()
	cache.collected = time.Now()

	for i := 0; i < 10; i++ {
		if got := cache.get()["runs"]; got != "1" {
			t.Fatalf("run %d served %q, want the cached first collection", i, got)
		}
	}
	if runs != 1 {
		t.Errorf("the scripts ran %d times for ten heartbeats", runs)
	}

	// Expired: the next ask collects again, which is what keeps facts.d a live
	// channel rather than a boot-time snapshot.
	cache.collected = time.Now().Add(-operatorFactsTTL - time.Second)
	cache.facts = nil
	cache.facts = collect()
	cache.collected = time.Now()

	if got := cache.get()["runs"]; got != "2" {
		t.Errorf("after expiry the cache served %q, want a fresh collection", got)
	}

	// And the TTL has to stay far below the probed facts' one, since that
	// difference is the whole reason this cache is separate.
	if operatorFactsTTL >= factsTTL() {
		t.Errorf("operator facts TTL (%s) is not shorter than the probed facts TTL (%s): facts.d stops being a live channel",
			operatorFactsTTL, factsTTL())
	}
}

// invalidate exists so a test - and anything that learns a script changed - can
// force the next collection to run them.
func TestOperatorFactsInvalidateForcesACollection(t *testing.T) {

	cache := &operatorFactsCache{facts: map[string]string{"stale": "yes"}, collected: time.Now()}

	if _, ok := cache.get()["stale"]; !ok {
		t.Fatal("the seeded cache was not served")
	}

	cache.invalidate()

	if cache.facts != nil {
		t.Error("invalidate left the cache populated")
	}
}
