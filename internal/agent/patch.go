package agent

import (
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The host's patch posture, as facts.
//
// "which hosts have pending updates, which of those are security fixes, and which
// are waiting on a reboot" is the first question anyone with a fleet asks, and
// konfig could not answer it while already knowing everything needed to: it
// detects the package manager, it reports facts, and it has a selector language
// over them. Reported as facts rather than as a new API, so every mechanism that
// already targets on facts targets on these too - `--fact security_updates!=0` is
// a converge of exactly the hosts that need one, with no new targeting.
//
// Off unless the host sets KONFIG_PATCH_FACTS_ENABLED - see patchFactsEnabled.
//
// Nothing here refreshes a package index. The counts come from the metadata the
// host already has, so a fact collection cannot put an `apt-get update` on every
// machine in the fleet, and a host whose metadata is stale reports what its
// metadata says rather than going to the network to find out. Keeping that
// metadata current is the host's own job (unattended-upgrades, dnf-makecache) or a
// declared `command` - either way, a decision an operator makes, not one a fact
// probe makes for them.

// defaultPatchFactsTTL is how long the patch posture is reused.
//
// An hour, not the five minutes the rest of the probed facts use, and it is
// off the heartbeat path entirely - see patchFactsCache.get. Two reasons, and the
// second is the one that matters. Pending updates change when the host refreshes
// its package index, which is daily on a default Debian or Fedora, so a
// five-minute TTL would fork a package manager 288 times a day to learn the same
// number. And these probes are *slow* in a way the other facts are not: an
// `apt-get -s upgrade` on a large system is seconds, and a host with a wedged
// package database will sit there until the 30-second probe deadline - which is
// the same 30 seconds after which the controlplane marks an agent offline.
const defaultPatchFactsTTL = time.Hour

// patchFactsTTLEnv raises or lowers it for a fleet that genuinely needs a
// fresher answer, in the same seconds-valued style as the other knobs.
const patchFactsTTLEnv = "KONFIG_PATCH_FACTS_TTL"

func patchFactsTTL() time.Duration {

	raw := strings.TrimSpace(os.Getenv(patchFactsTTLEnv))
	if raw == "" {
		return defaultPatchFactsTTL
	}
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds <= 0 {
		return defaultPatchFactsTTL
	}
	return time.Duration(seconds) * time.Second
}

// patchFactsEnabledEnv turns the patch posture on for a host.
//
// Off unless it is set, which is the same default the controlplane's half of the
// feature has and for a related reason: every other probed fact is a syscall or a
// file read, and these fork a package manager. A fleet that never asks the patch
// question should not pay an `apt-get -s upgrade` per host to have the answer
// waiting, and a host with a wedged package database should not run into the
// probe deadline for a number nobody reads. So the operator who wants
// `pending_updates` says so, per host, through the agent's own environment - the
// same way every other agent knob is set. With it unset the facts are simply
// absent, and an absent fact fails a selector rather than matching wrongly.
const patchFactsEnabledEnv = "KONFIG_PATCH_FACTS_ENABLED"

// patchFactsEnabled reports whether this host may be asked what it is waiting on.
// The spellings are the ones the controlplane's KONFIG_ADVISORIES_ENABLED
// accepts, so one feature is turned on one way at both ends.
func patchFactsEnabled() bool {

	switch strings.ToLower(strings.TrimSpace(os.Getenv(patchFactsEnabledEnv))) {
	case "1", "true", "yes", "on":
		return true
	default:
		return false
	}
}

// patchFactsCache holds the last patch posture probed, and refreshes it in the
// background rather than on the caller's goroutine.
//
// That is the whole difference from factsCache, and it is not an optimisation.
// The other probes are microseconds; these fork a package manager. A heartbeat
// that waited for one would be a heartbeat delayed by seconds - and by the full
// 30-second probe deadline on a host whose package database is locked or corrupt,
// which is exactly 30 seconds after which the controlplane marks the agent
// offline. An agent must not be able to look dead because it was asking apt a
// question. So the posture is reported one refresh behind: empty until the first
// probe returns, and up to a TTL stale after that, which is the right trade for a
// number that moves once a day.
type patchFactsCache struct {
	mutex      sync.Mutex
	facts      map[string]string
	collected  time.Time
	refreshing bool
	// probe is what asks the host, a field so a test can stand in for one: the
	// real probe's answer depends on the machine the test runs on, and the
	// behaviour worth pinning here is the caching, not apt.
	probe func() map[string]string
}

var patchFacts = &patchFactsCache{}

// get returns the patch posture, starting a refresh when it is stale. It never
// blocks on the host and never runs two probes at once.
func (c *patchFactsCache) get() map[string]string {

	c.mutex.Lock()

	stale := c.facts == nil || time.Since(c.collected) >= patchFactsTTL()
	start := stale && !c.refreshing
	if start {
		c.refreshing = true
	}
	facts := c.facts

	c.mutex.Unlock()

	if start {
		go c.refresh()
	}

	return facts
}

// refresh probes the host and replaces what get returns.
//
// A host that cannot answer still counts as collected: it stores an empty
// posture and waits out the TTL, rather than re-forking a package manager
// on every heartbeat because the last attempt found nothing.
func (c *patchFactsCache) refresh() {

	probe := c.probeFunc()
	probed := probe()

	c.mutex.Lock()
	defer c.mutex.Unlock()

	if probed == nil {
		probed = map[string]string{}
	}
	c.facts = probed
	c.collected = time.Now()
	c.refreshing = false
}

func (c *patchFactsCache) probeFunc() func() map[string]string {

	c.mutex.Lock()
	defer c.mutex.Unlock()

	if c.probe != nil {
		return c.probe
	}
	return probePatchPosture
}

// invalidate drops the cached posture so the next get refreshes.
func (c *patchFactsCache) invalidate() {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	c.facts = nil
	c.collected = time.Time{}
}

// probePatchPosture asks the host what it is waiting on.
//
// A fact it cannot determine is **omitted**, never guessed at zero. That is the
// same rule the service resource's enablement classification follows and for the
// same reason: `security_updates = 0` on a host whose package manager cannot
// classify a security update would tell an operator the host is clean when what
// is true is that nobody looked. An omitted fact fails a selector, which is
// visible; a wrong one matches the wrong hosts, which is not.
func probePatchPosture() map[string]string {

	facts := map[string]string{}

	manager, err := detectPackageManager()
	if err == nil {
		if total, security, known := pendingUpdates(manager); known {
			facts["pending_updates"] = strconv.Itoa(total)
			if security >= 0 {
				facts["security_updates"] = strconv.Itoa(security)
			}
		}
	}

	if required, known := rebootRequired(); known {
		facts["reboot_required"] = strconv.FormatBool(required)
	}

	return facts
}

// pendingUpdates counts the upgradable packages the host already knows about.
//
// The security count is -1 when the host's package manager has no notion of one
// (apk classifies nothing), which the caller turns into an omitted fact rather
// than a zero.
// apt is asked for a simulated upgrade, with locking off so it needs neither
// root nor the dpkg lock, and reads only the lists already on disk. dnf is
// asked cache-only, because check-update would otherwise refresh the metadata
// over the network, which is not a thing a fact probe may decide to do.
//
// The security count is the part to be careful with. --security needs the
// updateinfo a repository publishes, and a host whose repositories carry none
// reports no advisories, which is indistinguishable from none applying - so the
// count is trusted only when the plain check found something to classify. apk
// publishes no security classification at all, so the count is omitted rather
// than reported as zero.
func pendingUpdates(manager packageManager) (total, security int, known bool) {

	switch manager.binary {
	case "apt-get":
		output, _ := probeOutput("apt-get", "-s", "-o", "Debug::NoLocking=true", "upgrade")
		total, security = countAptUpgrades(string(output))
		return total, security, true

	case "dnf", "yum":
		output, _ := probeOutput(manager.binary, "-C", "--quiet", "check-update")
		total = countRpmUpgrades(string(output))

		security = -1
		if total > 0 {
			advisories, err := probeOutput(manager.binary, "-C", "--quiet", "--security", "check-update")
			if err == nil || len(advisories) > 0 {
				security = countRpmUpgrades(string(advisories))
			}
		} else {
			security = 0
		}
		return total, security, true

	case "apk":
		output, _ := probeOutput("apk", "version", "-l", "<")
		return countApkUpgrades(string(output)), -1, true

	default:
		return 0, -1, false
	}
}

// countAptUpgrades reads a simulated `apt-get upgrade`.
//
// Each package to be upgraded is an `Inst` line, and the parenthesised part names
// the origin it would come from: `Debian-Security:11/oldstable`,
// `Ubuntu:22.04/jammy-security`. The word is looked for only *after* the opening
// bracket, so a package called `apache2-security-patch` is not counted as a
// security update on the strength of its own name.
func countAptUpgrades(output string) (total, security int) {

	for _, line := range strings.Split(output, "\n") {

		if !strings.HasPrefix(strings.TrimSpace(line), "Inst ") {
			continue
		}
		total++

		_, origin, found := strings.Cut(line, "(")
		if found && strings.Contains(strings.ToLower(origin), "security") {
			security++
		}
	}

	return total, security
}

// countRpmUpgrades reads `dnf check-update`, which prints one
// `name.arch  version  repository` line per upgradable package.
//
// Two sections have to be skipped rather than counted. `Obsoleting Packages`
// lists packages that would be *replaced*, and counting them would report the
// same upgrade twice; and dnf prints its own notices (a metadata expiry line, a
// security advisory summary) that have nothing to count in them.
//
// A package line is exactly three fields, and its first names an
// architecture after a dot. A notice line is prose and matches neither.
func countRpmUpgrades(output string) int {

	count := 0

	for _, line := range strings.Split(output, "\n") {

		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, "Obsoleting Packages") {
			break
		}
		if strings.HasPrefix(trimmed, "Last metadata expiration check") ||
			strings.HasPrefix(trimmed, "Security:") {
			continue
		}

		fields := strings.Fields(trimmed)
		if len(fields) == 3 && strings.Contains(fields[0], ".") {
			count++
		}
	}

	return count
}

// countApkUpgrades reads `apk version -l '<'`, which prints a header and then one
// `name-version < available` line per upgradable package.
//
// The header apk prints above the list ("Installed: ... Available: ...")
// contains no comparison operator of its own.
func countApkUpgrades(output string) int {

	count := 0

	for _, line := range strings.Split(output, "\n") {

		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "Installed:") {
			continue
		}
		if strings.Contains(trimmed, "<") {
			count++
		}
	}

	return count
}

// rebootRequiredPaths are the files a Debian-family host leaves behind when a
// package it upgraded needs the machine restarted. /run is where it actually
// lives on anything modern; /var/run is the compatibility symlink, checked
// because a host old enough to need it is exactly the host most likely to be
// behind on patches.
var rebootRequiredPaths = []string{"/run/reboot-required", "/var/run/reboot-required"}

// rebootRequired reports whether the host is waiting on a restart, and whether it
// could be determined at all.
//
// The rpm-family answer, and the only one that is authoritative there: it
// compares what is running against what is installed. Exit 1 means a reboot
// is needed, 0 means it is not, so the exit code *is* the answer and a host
// without the tool has no answer rather than a negative one. A
// Debian-family host with no marker file has genuinely not been asked for a
// reboot: the absence is the answer, and update-notifier-common writing
// that file is standard on those hosts.
func rebootRequired() (required, known bool) {

	for _, path := range rebootRequiredPaths {
		if _, err := os.Stat(path); err == nil {
			return true, true
		}
	}

	if commandExists("needs-restarting") {
		return !probeSucceeds("needs-restarting", "-r"), true
	}

	if manager, err := detectPackageManager(); err == nil && manager.binary == "apt-get" {
		return false, true
	}

	return false, false
}
