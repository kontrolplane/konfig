package agent

import (
	"fmt"
	"strings"
	"sync"
)

// packageIndex is the host's installed set, read once per converge.
//
// Every `package` resource used to ask the host about exactly one package:
// `dpkg-query -W` per resource, and a second call when a version was pinned. A
// document declaring twenty packages therefore forked twenty to forty processes
// on every converge to establish that nothing had changed - and because the
// drift check is deliberately a full pass, that ran every five minutes on every
// host forever. Measured against the live fleet, `package` was the single
// largest contributor to converge time by an order of magnitude: 1,535 checks
// costing 157 seconds, against 1,445 `file` checks costing 99 milliseconds.
//
// The batch query that answers all of them at once already existed - it is what
// the inventory path uses - so this is the same one call and the same parsers,
// wired to the converge.
//
// Scoped to a converge rather than cached with a TTL, because a package set is
// exactly the thing konfig itself changes: a run that installs something must
// see it installed. reset marks the start of a run and invalidate marks a
// mutation within one, so the next reader re-reads.
type packageIndex struct {
	mu      sync.Mutex
	loaded  bool
	entries map[string][]string
	err     error
}

// convergePackages is the index for the run in progress. Package-global for the
// same reason cleanStateHash is: a converge runs on one goroutine, but the
// appliers reach it without a run object to thread through.
var convergePackages = &packageIndex{}

// reset drops the index at the start of a converge.
func (p *packageIndex) reset() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.loaded, p.entries, p.err = false, nil, nil
}

// invalidate drops the index after something changed the host's packages, so a
// later resource in the same run - or confirmVersion, checking the pin it just
// installed - reads the new truth rather than the snapshot taken before it.
func (p *packageIndex) invalidate() { p.reset() }

// lookup reports every installed version of one package.
//
// A slice rather than one string, because a host can hold several: kernels
// accumulate, and glibc.i686 sits beside glibc.x86_64. The per-package rpm query
// this replaces had no record separator, so those printed run together as one
// unparseable string and a pin on such a package could never be satisfied - the
// resource reinstalled on every converge and then hard-failed its own check.
//
// The error is returned rather than swallowed. Both callers used to discard it,
// so a `dpkg-query` that timed out or a corrupt package database read as "not
// installed": for `ensure: present` konfig reinstalled on every converge and
// reported changed, and for `ensure: absent` it reported unchanged and missed
// real drift. A probe that could not answer is a fact about the host, not an
// answer about the package.
func (p *packageIndex) lookup(manager packageManager, name string) ([]string, error) {

	p.mu.Lock()
	defer p.mu.Unlock()

	if !p.loaded {
		p.entries, p.err = readInstalledPackages(manager)
		p.loaded = true
	}
	if p.err != nil {
		return nil, p.err
	}

	return p.entries[name], nil
}

// readInstalledPackages runs the one batch query the host's manager offers and
// reduces it to name -> version.
func readInstalledPackages(manager packageManager) (map[string][]string, error) {

	var output []byte
	var err error
	var parse func(string) []map[string]string

	switch manager.binary {
	case "apt-get":
		output, err = probeOutput("dpkg-query", "-W", "-f", "${Status}\\t${Package}\\t${Version}\\n")
		parse = parseDpkgInventory

	case "dnf", "yum":
		// The epoch is in the format and every record ends in a newline, which
		// the per-package query this replaces had neither of. Without the
		// separator, a package installed for two architectures - glibc.i686 and
		// glibc.x86_64, or several kernels - printed both versions run together
		// as one unparseable string; without the epoch, a pin carrying one could
		// never be satisfied. Either way the resource reinstalled on every
		// converge and then hard-failed its own version check.
		output, err = probeOutput("rpm", "-qa", "--qf", "%{NAME}\\t%{EPOCH}:%{VERSION}-%{RELEASE}\\n")
		parse = parseRpmInventory

	case "apk":
		output, err = probeOutput("apk", "info", "-v")
		parse = parseApkInventory

	default:
		return nil, fmt.Errorf("konfig cannot list packages with %s", manager.binary)
	}

	if err != nil {
		return nil, fmt.Errorf("listing installed packages with %s: %w", manager.binary, err)
	}

	entries := map[string][]string{}
	for _, row := range parse(string(output)) {
		name := row["package"]
		entries[name] = append(entries[name], strings.TrimSpace(row["version"]))
	}
	return entries, nil
}
