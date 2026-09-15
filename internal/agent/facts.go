package agent

import (
	"fmt"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const factsFilePath = "/etc/konfig/facts"

// factsDirPath holds executables that print `key=value` lines, which is konfig's
// equivalent of salt's custom grains: a fact konfig has no way to know about - a
// rack position, an application version, a licence tier - without teaching the
// agent binary about it.
//
// A var rather than a const so the directory walk can be exercised against a
// temporary directory: the two things it must get right (an executable runs, a
// symlink does not) are only testable against a real one.
var factsDirPath = "/etc/konfig/facts.d"

// factsDirPathForTest points the walk at another directory and returns the
// previous one, so a test can restore it.
func factsDirPathForTest(path string) string {
	previous := factsDirPath
	factsDirPath = path
	return previous
}

// defaultFactsTTL is how long a probed fact is reused before the host is asked
// again. Five minutes, matching the drift check: a fact that changed is picked up
// within one converge cycle, which is the same latency a configuration change
// already has, so nothing waits longer on a stale fact than it already waited.
const defaultFactsTTL = 5 * time.Minute

// factsCache holds the probed half of the fact set.
//
// collectFacts used to run in full on every heartbeat, which for a ten-second
// interval meant a `uname` fork, a package-manager and init-system detection
// walking PATH, three file reads and a fresh UDP socket, per agent, six times a
// minute, forever. None of it was slow enough to notice on one host and all of
// it was pointless: a kernel release does not change without a reboot, and a
// reboot restarts the agent. Measured by `go test ./internal/agent -bench Facts`, a
// cached collection is ~3.4 µs against ~1.76 ms for a full probe, so the
// heartbeat's fact cost drops by roughly 500×.
//
// What is *not* cached is as deliberate as what is. The operator-supplied facts
// - the file, the environment, and the facts.d executables - are re-read every
// time, because they are the channel through which a fact is meant to change
// while the agent runs, and caching them would make konfig ignore the one part of
// this an operator can actually edit.
type factsCache struct {
	mutex     sync.Mutex
	probed    map[string]string
	collected time.Time
}

var hostFacts = &factsCache{}

// factsTTL is how long probed facts are reused, overridable per host for a fleet
// where something genuinely does move faster than the default.
func factsTTL() time.Duration {

	raw := strings.TrimSpace(os.Getenv("KONFIG_FACTS_TTL"))
	if raw == "" {
		return defaultFactsTTL
	}
	ttl, err := time.ParseDuration(raw)
	if err != nil || ttl < 0 {
		return defaultFactsTTL
	}
	return ttl
}

// collectFacts gathers the facts this agent reports: operator-defined custom
// facts (from the AGENT_FACTS env, a facts file, and executables in facts.d)
// overlaid with the probed built-ins, which always win so they cannot be spoofed.
//
// Operator-supplied, lowest precedence and never cached, in increasing
// order of specificity: the file is the host's, the directory is generated,
// the environment is the unit's. The patch posture is opt-in and last: it is the
// only fact collection that forks a package manager, so a host reports it only
// once KONFIG_PATCH_FACTS_ENABLED says to (see patchFactsEnabled), and even then
// off its own cache and refreshed off this goroutine, because a heartbeat that
// waited for a locked dpkg database would take longer than the controlplane's own
// offline threshold. See patchFactsCache.
func collectFacts() map[string]string {

	operator := map[string]string{}

	for key, value := range parseFacts(readFactsFile()) {
		operator[key] = value
	}
	for key, value := range directoryFacts.get() {
		operator[key] = value
	}
	for key, value := range parseFacts(os.Getenv("AGENT_FACTS")) {
		operator[key] = value
	}

	// Filtered before the overlay rather than overwritten by it. The overlay
	// only protects a built-in konfig could actually probe on this host; see
	// reservedFactNames for why that is not the same thing.
	facts := admissibleFacts(operator)

	for key, value := range hostFacts.get() {
		facts[key] = value
	}

	if patchFactsEnabled() {
		for key, value := range patchFacts.get() {
			facts[key] = value
		}
	}

	return facts
}

// operatorFactsTTL bounds how often the executables in facts.d are run.
//
// They were deliberately uncached, and the argument for that is real: operator
// facts are the channel through which a fact is meant to change while the agent
// runs, so caching them the way probed facts are cached - minutes - would make
// that channel useless. But uncached meant forking every script in the directory
// on every heartbeat, which is six times a minute per script, forever, on every
// host in the fleet.
//
// A few seconds keeps the property and removes most of the cost: a fact that
// changes is still picked up within one beat of the change, and the fork rate
// drops by most of a factor of six. It is deliberately much shorter than the
// probed facts' TTL, because that is the difference the original comment was
// actually protecting.
const operatorFactsTTL = 25 * time.Second

// directoryFacts caches what the facts.d executables reported.
var directoryFacts = &operatorFactsCache{}

// The refresh runs off the caller's goroutine, for the reason patchFactsCache
// documents at length and which applies here with more force: each script is
// bounded by the 30-second probe deadline, they run one after another, and
// collectFacts is called synchronously on the heartbeat path. So a single
// facts.d script that hung delayed the next beat past the controlplane's
// offline threshold (types.AgentOfflineAfter) - and because the TTL is shorter than the
// threshold, the agent then cycled online, offline, online forever, with a live
// process and a console that flickered. A directory of scripts did it at a
// fraction of one script's cost.
//
// One refresh behind is the right trade for facts that were already a TTL cache:
// nothing an operator would notice, against an availability failure that looked
// like a network problem.
type operatorFactsCache struct {
	mutex      sync.Mutex
	facts      map[string]string
	collected  time.Time
	refreshing bool
	// collect is what walks the directory, a field so a test can stand in for
	// one and pin the caching without forking anything.
	collect func() map[string]string
}

// get returns the directory's facts, starting a refresh when they are stale. It
// never blocks on a script and never runs two walks at once.
func (c *operatorFactsCache) get() map[string]string {

	c.mutex.Lock()

	stale := c.facts == nil || time.Since(c.collected) >= operatorFactsTTL
	start := stale && !c.refreshing
	if start {
		c.refreshing = true
	}
	facts := c.facts
	collect := c.collect

	c.mutex.Unlock()

	if start {
		go c.refresh(collect)
	}

	return facts
}

// refresh walks the directory and replaces what get returns.
//
// A walk that found nothing still counts as collected, so an empty or failing
// directory waits out the TTL rather than re-forking on every heartbeat.
func (c *operatorFactsCache) refresh(collect func() map[string]string) {

	if collect == nil {
		collect = factsFromDirectory
	}
	collected := collect()

	c.mutex.Lock()
	defer c.mutex.Unlock()

	if collected == nil {
		collected = map[string]string{}
	}
	c.facts = collected
	c.collected = time.Now()
	c.refreshing = false
}

// invalidate drops the cache, so the next collection runs the scripts again.
func (c *operatorFactsCache) invalidate() {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	c.facts = nil
}

// get returns the probed facts, re-probing only when the cache has expired.
func (c *factsCache) get() map[string]string {

	c.mutex.Lock()
	defer c.mutex.Unlock()

	if c.probed != nil && time.Since(c.collected) < factsTTL() {
		return c.probed
	}

	c.probed = probeFacts()
	c.collected = time.Now()
	return c.probed
}

// invalidate drops the cache, so the next collection probes the host again. Used
// by tests, and worth having for any future caller that knows a fact moved.
func (c *factsCache) invalidate() {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	c.probed = nil
}

// probeFacts asks the host everything konfig knows how to ask it. Every probe
// returns empty rather than an error when it cannot read the host: a missing fact
// is a selector that does not match, which is recoverable, while a fact reported
// as a wrong value is a selector that matches the wrong hosts.
// The hostname fact is the fully qualified name, which is what a certificate, a
// monitoring label and most inventories key on, and what `hostname` is not on
// any host whose short name is set the usual way. Addresses are reported twice:
// `ip` is the one the host would route from and stays the fact a document
// interpolates, while `ips` is the full set, because a host with a management
// interface, a service interface and a tunnel has three and "which hosts are on
// the storage network" was unanswerable with only the first.
//
// Distro identity lets config target agents by Linux flavour. Virtualization
// says what the host runs on, for the common case of a state that applies only
// on metal or only in a container - installing a hypervisor guest agent,
// skipping a sysctl a container cannot set - which previously needed a
// `command` guard per resource. The detected package manager and init system
// let config branch on how this host installs packages and manages services,
// apt against apk and systemd against SysV, which are the natural axes for
// cross-distro state.
func probeFacts() map[string]string {

	facts := map[string]string{}

	hostname, _ := os.Hostname()
	facts["hostname"] = hostname
	facts["os"] = runtime.GOOS
	facts["arch"] = runtime.GOARCH
	facts["cpus"] = strconv.Itoa(runtime.NumCPU())

	if fqdn := hostFQDN(hostname); fqdn != "" {
		facts["fqdn"] = fqdn
	}

	if memory := memoryTotal(); memory != "" {
		facts["memory"] = memory
	}

	if ip := primaryIP(); ip != "" {
		facts["ip"] = ip
	}
	if addresses := allAddresses(); addresses != "" {
		facts["ips"] = addresses
	}

	if id, version := osRelease(); id != "" {
		facts["distro"] = id
		if version != "" {
			facts["distro_version"] = version
		}
	}
	if release := kernelRelease(); release != "" {
		facts["kernel"] = release
	}

	if virtualization := virtualizationType(); virtualization != "" {
		facts["virtual"] = virtualization
	}

	if manager, err := detectPackageManager(); err == nil {
		facts["package_manager"] = manager.binary
	}
	if manager, err := detectServiceManager(); err == nil {
		facts["init"] = string(manager)
	}

	for key, value := range cloudFacts() {
		facts[key] = value
	}

	return facts
}

// readFactsFile returns the facts file's content, or empty when there is none.
func readFactsFile() string {

	contents, err := os.ReadFile(factsFilePath)
	if err != nil {
		return ""
	}
	return string(contents)
}

// factsFromDirectory runs every executable in facts.d and parses its `key=value`
// output, which is how a host reports something konfig has no way to know.
//
// Each one is a probe rather than a work command: 30 seconds, because a fact
// script that has not answered by then is itself the symptom, and it runs on
// every heartbeat - an unbounded one would wedge the fact collection and take the
// heartbeat with it, and an agent that stops heartbeating is an agent that reads
// as offline while its process is fine.
//
// Sorted, so two scripts setting the same key resolve the same way on every
// host rather than by directory order. Regular and executable only. A
// symlink is skipped rather than followed for the same reason the
// git-source walk skips one: this directory can be written by something
// less trusted than the agent, and konfig running as root must not execute
// a link to whatever it points at today.
func factsFromDirectory() map[string]string {

	facts := map[string]string{}

	entries, err := os.ReadDir(factsDirPath)
	if err != nil {
		return facts
	}

	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	sort.Strings(names)

	// The directory itself, before anything in it runs.
	//
	// Everything below executes as root, so whatever can write here chooses what
	// root runs on this host every twenty-five seconds. The packaged installers
	// set /etc/konfig to 0700, which is the only reason this was ever safe - but
	// `chmod 0755 /etc/konfig/facts.d`, which is the obvious thing to do when a
	// non-root process needs to drop a fact in, silently converted the feature
	// into local privilege escalation with nothing said about it.
	//
	// Warn and skip rather than refuse to start: an agent that stopped
	// converging because of a directory mode would be a worse outage than the
	// one this prevents, and a fleet that has been targeting on these facts must
	// not lose them without anybody being told why.
	if info, err := os.Stat(factsDirPath); err == nil && !writableByOthers(info.Mode(), factsDirPath, "directory") {
		return facts
	}

	for _, name := range names {
		path := filepath.Join(factsDirPath, name)

		info, err := os.Lstat(path)
		if err != nil {
			continue
		}

		// A symlink is not followed, a directory is not run, and a file nothing
		// can execute is not a fact collector. None of the three is worth a
		// warning: a README in facts.d is a normal thing to have.
		if !info.Mode().IsRegular() || info.Mode().Perm()&0o111 == 0 {
			continue
		}

		if !writableByOthers(info.Mode(), path, "script") {
			continue
		}

		output, err := probeOutput(path)
		if err != nil {
			// The only place a broken collector is visible. Without this a
			// script that failed every time - wrong interpreter, missing
			// dependency, thirty-second timeout - was indistinguishable from a
			// script the operator never wrote: no fact, no log, no event.
			//
			// Once per script rather than per run: this is on a twenty-five
			// second cycle, forever.
			warnOnceAboutFacts("script:"+path,
				"a facts.d script failed, so the facts it reports are missing from this host",
				slog.String("script", path),
				slog.Any("error", err))
			continue
		}

		for key, value := range parseFacts(string(output)) {
			facts[key] = value
		}
	}

	return facts
}

// writableByOthers reports whether a path is safe to trust, warning when it is
// not. Named for the condition that matters: group- or world-write on anything
// on this path means someone other than root picks what root executes.
func writableByOthers(mode os.FileMode, path string, kind string) bool {

	if mode.Perm()&0o022 == 0 {
		return true
	}

	warnOnceAboutFacts("writable:"+path,
		"a facts.d "+kind+" is writable by users other than its owner, so konfig will not run it; chmod go-w to restore it",
		slog.String("path", path),
		slog.String("mode", fmt.Sprintf("%04o", mode.Perm())))

	return false
}

// hostFQDN resolves the host's fully qualified name. Empty when resolution says
// nothing more than the short name already did, so a host with no domain reports
// no fqdn rather than one that merely repeats `hostname`.
//
// A short name with no dot is what this is trying to complete; one that
// already has a domain is its own fqdn. CNAME resolution is the other half:
// a host whose reverse lookup says nothing often still resolves forward
// through /etc/hosts.
func hostFQDN(hostname string) string {

	if hostname == "" {
		return ""
	}
	if strings.Contains(hostname, ".") {
		return hostname
	}

	names, err := net.LookupAddr(hostname)
	if err == nil {
		for _, name := range names {
			if candidate := strings.TrimSuffix(name, "."); strings.Contains(candidate, ".") {
				return candidate
			}
		}
	}

	if canonical, err := net.LookupCNAME(hostname); err == nil {
		if candidate := strings.TrimSuffix(canonical, "."); strings.Contains(candidate, ".") {
			return candidate
		}
	}

	return ""
}

// primaryIP returns the host's primary IPv4 address: the source address the
// kernel would use to reach a public host. The UDP "dial" sends nothing, it
// only resolves the route, so this works offline. Empty when unavailable.
func primaryIP() string {
	conn, err := net.Dial("udp", "8.8.8.8:80")
	if err != nil {
		return ""
	}
	defer conn.Close()
	if addr, ok := conn.LocalAddr().(*net.UDPAddr); ok {
		return addr.IP.String()
	}
	return ""
}

// allAddresses returns every non-loopback address the host holds, comma
// separated and sorted so the fact is stable across collections and a selector
// comparing it does not flap.
//
// A down interface's address is not one this host is reachable on, and
// reporting it would have a selector match a host that cannot answer.
func allAddresses() string {

	interfaces, err := net.Interfaces()
	if err != nil {
		return ""
	}

	addresses := []string{}
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		list, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, address := range list {
			ipNet, ok := address.(*net.IPNet)
			if !ok || ipNet.IP.IsLoopback() || ipNet.IP.IsLinkLocalUnicast() {
				continue
			}
			addresses = append(addresses, ipNet.IP.String())
		}
	}

	sort.Strings(addresses)
	return strings.Join(addresses, ",")
}

// virtualizationType reports what this host runs on: a hypervisor's name, a
// container runtime, or "physical".
//
// systemd-detect-virt is asked first because it is the most complete answer on
// any host that has it, and the DMI and cgroup fallbacks cover the containers and
// minimal images that do not. Empty on a host konfig cannot read at all, which is
// every non-Linux one.
// Exit 1 from the detector means "none", which is an answer rather than a
// failure, so the output is read either way, and anything else falls through to
// the fallbacks rather than reporting nothing. Container runtimes are checked
// first, leaving their marks in the filesystem rather than in DMI: a container
// on a VM should report as the container, which is the boundary a state
// actually cares about. DMI names the hypervisor on a full VM.
func virtualizationType() string {

	if commandExists("systemd-detect-virt") {
		output, _ := probeCombined("systemd-detect-virt")
		switch word := strings.TrimSpace(string(output)); word {
		case "":
		case "none":
			return "physical"
		default:
			return word
		}
	}

	if _, err := os.Stat("/.dockerenv"); err == nil {
		return "docker"
	}
	if data, err := os.ReadFile("/proc/1/cgroup"); err == nil {
		content := string(data)
		for marker, name := range map[string]string{
			"/docker": "docker", "/lxc": "lxc", "containerd": "containerd", "/kubepods": "kubernetes",
		} {
			if strings.Contains(content, marker) {
				return name
			}
		}
	}

	vendor := strings.TrimSpace(readFirstLine("/sys/class/dmi/id/sys_vendor"))
	product := strings.TrimSpace(readFirstLine("/sys/class/dmi/id/product_name"))
	for _, candidate := range []struct{ match, name string }{
		{"QEMU", "kvm"},
		{"KVM", "kvm"},
		{"VMware", "vmware"},
		{"VirtualBox", "virtualbox"},
		{"Xen", "xen"},
		{"Microsoft Corporation", "hyperv"},
		{"Amazon EC2", "kvm"},
		{"Google", "kvm"},
		{"Bochs", "kvm"},
	} {
		if strings.Contains(vendor, candidate.match) || strings.Contains(product, candidate.match) {
			return candidate.name
		}
	}

	if vendor != "" {
		return "physical"
	}
	return ""
}

// readFirstLine returns a file's first line, or empty when it cannot be read.
// The DMI and cloud-metadata files are single-valued, so this is what reading
// them means.
func readFirstLine(path string) string {

	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	line, _, _ := strings.Cut(string(data), "\n")
	return strings.TrimSpace(line)
}

// memoryTotal returns the host's total RAM as a human-readable string (e.g.
// "15.6 GiB"), read from /proc/meminfo's MemTotal. Empty when it cannot be
// determined (e.g. on macOS during development, which has no /proc). Unlike cpus
// (runtime.NumCPU), memory has no stdlib source, so it is read from the OS.
func memoryTotal() string {
	data, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		if !strings.HasPrefix(line, "MemTotal:") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			return ""
		}
		kib, err := strconv.ParseInt(fields[1], 10, 64)
		if err != nil {
			return ""
		}
		return humanizeKiB(kib)
	}
	return ""
}

// humanizeKiB formats a kibibyte count as the largest IEC unit that keeps the
// value >= 1, with one decimal unless the value is whole or large.
func humanizeKiB(kib int64) string {
	units := []string{"KiB", "MiB", "GiB", "TiB", "PiB"}
	value := float64(kib)
	unit := 0
	for value >= 1024 && unit < len(units)-1 {
		value /= 1024
		unit++
	}
	if value >= 100 || value == float64(int64(value)) {
		return fmt.Sprintf("%.0f %s", value, units[unit])
	}
	return fmt.Sprintf("%.1f %s", value, units[unit])
}

// osRelease reads the distro ID and version from /etc/os-release (empty when it
// is absent, e.g. on macOS during development).
func osRelease() (id, version string) {
	data, err := os.ReadFile("/etc/os-release")
	if err != nil {
		return "", ""
	}
	return parseOSRelease(string(data))
}

// parseOSRelease extracts ID and VERSION_ID from os-release content.
func parseOSRelease(content string) (id, version string) {
	for _, line := range strings.Split(content, "\n") {
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		value = strings.Trim(strings.TrimSpace(value), `"`)
		switch strings.TrimSpace(key) {
		case "ID":
			id = value
		case "VERSION_ID":
			version = value
		}
	}
	return id, version
}

// kernelRelease returns the running kernel release (`uname -r`), or empty when
// it cannot be determined.
func kernelRelease() string {
	output, err := probeOutput("uname", "-r")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(output))
}

// parseFacts reads `key=value` facts separated by commas or newlines, ignoring
// blank lines and entries without a key.
func parseFacts(raw string) map[string]string {

	facts := map[string]string{}

	fields := strings.FieldsFunc(raw, func(r rune) bool {
		return r == ',' || r == '\n'
	})

	for _, field := range fields {
		key, value, ok := strings.Cut(field, "=")
		key = strings.TrimSpace(key)
		if !ok || key == "" {
			continue
		}
		facts[key] = strings.TrimSpace(value)
	}

	return facts
}
