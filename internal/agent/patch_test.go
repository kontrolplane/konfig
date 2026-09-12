package agent

import (
	"strconv"
	"sync"
	"testing"
	"time"
)

// The parsers are what can be wrong here, and they are wrong invisibly: a count
// that is too low reads as a patched fleet. Each is fed the output its tool
// actually prints.

// A simulated apt upgrade on a Debian host with a mix of security and ordinary
// updates, including the two shapes that trip a naive parser: a package whose
// own name contains "security", and the Conf lines that follow every Inst.
const aptSimulation = `NOTE: This is only a simulation!
      apt-get needs root privileges for real execution.
Reading package lists...
Building dependency tree...
The following packages will be upgraded:
  curl libc6 tzdata apache2-security-patch
4 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.
Inst libc6 [2.31-13] (2.31-13+deb11u5 Debian-Security:11/oldstable [amd64])
Conf libc6 (2.31-13+deb11u5 Debian-Security:11/oldstable [amd64])
Inst curl [7.74.0-1.3+deb11u7] (7.74.0-1.3+deb11u11 Debian:11.9/oldstable, Debian-Security:11/oldstable [amd64])
Conf curl (7.74.0-1.3+deb11u11 Debian:11.9/oldstable [amd64])
Inst tzdata [2021a-1+deb11u10] (2024a-0+deb11u1 Debian:11.9/oldstable [all])
Conf tzdata (2024a-0+deb11u1 Debian:11.9/oldstable [all])
Inst apache2-security-patch [1.0] (1.1 Debian:11.9/oldstable [all])
Conf apache2-security-patch (1.1 Debian:11.9/oldstable [all])
`

// TestCountingAptUpgrades counts two upgrades from a -Security suite and
// excludes a third whose name merely contains the word: reporting a security
// update that is not one is how a patch window gets scheduled for nothing.
func TestCountingAptUpgrades(t *testing.T) {

	total, security := countAptUpgrades(aptSimulation)

	if total != 4 {
		t.Errorf("total = %d, want the 4 Inst lines (Conf lines are the same upgrades again)", total)
	}
	if security != 2 {
		t.Errorf("security = %d, want 2; a package named apache2-security-patch is not a security update", security)
	}
}

func TestAnUpToDateAptHostCountsNothing(t *testing.T) {

	total, security := countAptUpgrades(`Reading package lists...
Building dependency tree...
Calculating upgrade...
0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.
`)

	if total != 0 || security != 0 {
		t.Errorf("an up-to-date host reported %d pending, %d security", total, security)
	}
}

// An Ubuntu host spells its security suite differently from a Debian one, and the
// parser must not be reading one distribution's word for it.
func TestUbuntuSecuritySuiteIsCounted(t *testing.T) {

	_, security := countAptUpgrades(
		`Inst openssl [3.0.2-0ubuntu1.10] (3.0.2-0ubuntu1.15 Ubuntu:22.04/jammy-security [amd64])` + "\n")

	if security != 1 {
		t.Errorf("security = %d, want the jammy-security suite counted", security)
	}
}

// dnf prints package lines and, below them, the packages an upgrade would
// replace. Counting the second section reports the same upgrade twice.
const dnfCheckUpdate = `
bash.x86_64                          5.1.8-9.el9              baseos
kernel.x86_64                        5.14.0-362.8.1.el9_3     baseos
openssl-libs.x86_64                  1:3.0.7-24.el9           baseos

Obsoleting Packages
grub2-tools.x86_64                   1:2.06-61.el9            baseos
`

func TestCountingRpmUpgrades(t *testing.T) {

	if got := countRpmUpgrades(dnfCheckUpdate); got != 3 {
		t.Errorf("count = %d, want 3; the Obsoleting Packages section is the same upgrades again", got)
	}
}

// dnf's own notices are prose, and prose has to count for nothing.
func TestRpmNoticesAreNotPackages(t *testing.T) {

	notices := `Last metadata expiration check: 0:12:34 ago on Mon 25 Aug 2026.
Security: kernel-5.14.0 is an installed security update
bash.x86_64                          5.1.8-9.el9              baseos
`

	if got := countRpmUpgrades(notices); got != 1 {
		t.Errorf("count = %d, want only the one package line", got)
	}
	if got := countRpmUpgrades(""); got != 0 {
		t.Errorf("an empty answer counted %d", got)
	}
}

// apk prints a header above its list, and the list is what counts.
func TestCountingApkUpgrades(t *testing.T) {

	output := `Installed:                Available:
busybox-1.36.1-r5       < 1.36.1-r7
musl-1.2.4-r2           < 1.2.4-r3
`

	if got := countApkUpgrades(output); got != 2 {
		t.Errorf("count = %d, want 2", got)
	}
	if got := countApkUpgrades("Installed:                Available:\n"); got != 0 {
		t.Errorf("an up-to-date apk host counted %d", got)
	}
}

// A fact konfig cannot determine is omitted, never reported as zero: "no security
// updates" and "nobody could tell" are different answers, and only one of them
// means the host is clean.
//
// apk publishes no security classification at all, so its count comes back
// as -1 and the probe omits the fact rather than reporting a reassuring
// zero. (No apk on the machine running this, so the counts are the
// empty-output ones; what is asserted is the classification, not the
// number.)
func TestAnUndeterminedCountIsOmittedRatherThanZero(t *testing.T) {

	total, security, known := pendingUpdates(packageManager{binary: "pkg_add"})
	if known {
		t.Errorf("a package manager konfig cannot count reported %d/%d as known", total, security)
	}

	_, security, known = pendingUpdates(packageManager{binary: "apk"})
	if !known {
		t.Error("apk cannot count pending updates at all, which it can")
	}
	if security != -1 {
		t.Errorf("apk reported a security count of %d; it classifies nothing, so the fact must be omitted", security)
	}
}

// The cache is the part with real behaviour: it must never make the caller wait
// on a package manager, because the heartbeat is the caller and the controlplane
// marks an agent offline after thirty seconds.
// The first call finds nothing cached, starts the probe and returns anyway;
// another call while that probe is still running must not start a second; and
// the posture arrives once the probe returns.
func TestThePatchProbeNeverBlocksTheCaller(t *testing.T) {

	release := make(chan struct{})
	var probes int
	var mutex sync.Mutex

	cache := &patchFactsCache{probe: func() map[string]string {
		mutex.Lock()
		probes++
		mutex.Unlock()
		<-release
		return map[string]string{"pending_updates": "7"}
	}}

	done := make(chan map[string]string, 1)
	go func() { done <- cache.get() }()

	select {
	case facts := <-done:
		if len(facts) != 0 {
			t.Errorf("the first call returned %v, want nothing until a probe has answered", facts)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("get blocked on the probe: a heartbeat would have waited with it")
	}

	cache.get()
	cache.get()

	close(release)

	deadline := time.Now().Add(2 * time.Second)
	for {
		if facts := cache.get(); facts["pending_updates"] == "7" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the probe's answer never reached the cache")
		}
		time.Sleep(5 * time.Millisecond)
	}

	mutex.Lock()
	defer mutex.Unlock()
	if probes != 1 {
		t.Errorf("%d probes ran concurrently, want 1: a slow package manager would be forked once per heartbeat", probes)
	}
}

// A host that can answer nothing must still count as collected, or every
// heartbeat re-forks a package manager to be told nothing again.
//
// Give any (incorrect) second probe a chance to start before counting.
func TestAHostThatCannotAnswerIsNotReprobedEveryTime(t *testing.T) {

	var probes int
	cache := &patchFactsCache{probe: func() map[string]string { probes++; return nil }}

	cache.get()
	waitForProbe(t, cache)

	for index := 0; index < 5; index++ {
		cache.get()
	}
	time.Sleep(20 * time.Millisecond)

	if probes != 1 {
		t.Errorf("a host with no answer was probed %d times, want 1 until the TTL passes", probes)
	}
}

// The TTL is what makes the posture eventually current, and it is deliberately
// far longer than the other facts': pending updates move when the host refreshes
// its index, which is daily.
//
// A value that does not parse, or is not positive, falls back rather than
// leaving a fleet probing apt on every heartbeat.
func TestThePatchTTLIsSeparateAndLong(t *testing.T) {

	if patchFactsTTL() != defaultPatchFactsTTL {
		t.Errorf("default TTL = %s, want %s", patchFactsTTL(), defaultPatchFactsTTL)
	}
	if defaultPatchFactsTTL <= defaultFactsTTL {
		t.Errorf("the patch TTL (%s) is not longer than the ordinary fact TTL (%s), which is the whole reason it is its own cache",
			defaultPatchFactsTTL, defaultFactsTTL)
	}

	t.Setenv(patchFactsTTLEnv, "120")
	if patchFactsTTL() != 2*time.Minute {
		t.Errorf("TTL with the override = %s, want 2m", patchFactsTTL())
	}

	for _, bad := range []string{"soon", "-1", "0"} {
		t.Setenv(patchFactsTTLEnv, bad)
		if patchFactsTTL() != defaultPatchFactsTTL {
			t.Errorf("TTL with %q = %s, want the default", bad, patchFactsTTL())
		}
	}
}

// An expired posture is refreshed, and the caller still does not wait for it.
//
// Past the one-second TTL, the next read starts a second probe and returns
// the posture it already had.
func TestAnExpiredPostureIsRefreshed(t *testing.T) {

	t.Setenv(patchFactsTTLEnv, "1")

	count := 0
	cache := &patchFactsCache{probe: func() map[string]string {
		count++
		return map[string]string{"pending_updates": strconv.Itoa(count)}
	}}

	cache.get()
	waitForProbe(t, cache)
	if got := cache.get()["pending_updates"]; got != "1" {
		t.Fatalf("first posture = %q", got)
	}

	cache.mutex.Lock()
	cache.collected = time.Now().Add(-2 * time.Second)
	cache.mutex.Unlock()

	if got := cache.get()["pending_updates"]; got != "1" {
		t.Errorf("a stale read returned %q, want the previous posture rather than a wait", got)
	}
	waitForProbe(t, cache)
	if got := cache.get()["pending_updates"]; got != "2" {
		t.Errorf("posture after the refresh = %q, want the new probe's answer", got)
	}
}

// waitForProbe blocks until any in-flight background probe has landed.
func waitForProbe(t *testing.T, cache *patchFactsCache) {

	t.Helper()

	deadline := time.Now().Add(2 * time.Second)
	for {
		cache.mutex.Lock()
		settled := !cache.refreshing && cache.facts != nil
		cache.mutex.Unlock()
		if settled {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("a background probe never settled")
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// The posture is opt-in, and the default is what matters: a fleet that never
// asks the patch question must not fork a package manager on every host to keep
// an answer nobody reads warm. The spellings are the controlplane switch's, so
// one feature is turned on one way at both ends.
func TestThePatchPostureIsOptIn(t *testing.T) {

	if patchFactsEnabled() {
		t.Error("the patch posture is on with the switch unset, want opt-in")
	}

	for _, on := range []string{"1", "true", "TRUE", "yes", "on"} {
		t.Setenv(patchFactsEnabledEnv, on)
		if !patchFactsEnabled() {
			t.Errorf("%q did not turn the patch posture on", on)
		}
	}

	for _, off := range []string{"", " ", "0", "false", "no", "sometimes"} {
		t.Setenv(patchFactsEnabledEnv, off)
		if patchFactsEnabled() {
			t.Errorf("%q turned the patch posture on, want only the affirmative spellings", off)
		}
	}
}

// And the switch is read where the cost is: with it unset no probe is started at
// all, so the facts are absent rather than zero - an absent fact fails a selector,
// which is visible, where a zero would read as a host with nothing to patch.
func TestPatchFactsAreProbedOnlyWhenEnabled(t *testing.T) {

	var probes int
	var mutex sync.Mutex

	original := patchFacts
	t.Cleanup(func() { patchFacts = original })

	patchFacts = &patchFactsCache{probe: func() map[string]string {
		mutex.Lock()
		probes++
		mutex.Unlock()
		return map[string]string{"pending_updates": "3"}
	}}

	if got, found := collectFacts()["pending_updates"]; found {
		t.Errorf("pending_updates = %q with the switch unset, want the fact absent", got)
	}

	time.Sleep(20 * time.Millisecond)

	mutex.Lock()
	started := probes
	mutex.Unlock()
	if started != 0 {
		t.Errorf("a package manager was forked %d times with the feature off, want none", started)
	}

	t.Setenv(patchFactsEnabledEnv, "true")

	collectFacts()
	waitForProbe(t, patchFacts)

	if got := collectFacts()["pending_updates"]; got != "3" {
		t.Errorf("pending_updates with the switch on = %q, want the probe's answer", got)
	}
}
