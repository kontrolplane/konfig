package agent

import (
	"log/slog"
	"sort"
	"strings"
	"sync"
)

// reservedFactNames is every name konfig reports itself.
//
// The overlay in collectFacts puts probed facts on top of operator facts, which
// looks like it makes a built-in unspoofable - and for four of them it does,
// because probeFacts sets hostname, os, arch and cpus unconditionally. Every
// other built-in is inside an `if`: no /etc/os-release means no `distro` key at
// all, no route means no `ip`, and an absent key overlays nothing. So on exactly
// the hosts where konfig cannot determine a fact, an operator fact of the same
// name was being reported as though konfig had probed it - and a selector on
// `distro == "ubuntu"` matched a host that had simply claimed to be one.
//
// Reserving the names closes that, and closes it the same way everywhere rather
// than depending on what this particular host could answer. A dropped fact is a
// selector that does not match, which is recoverable; a fact reported as a wrong
// value is a selector that matches the wrong hosts, which is not.
//
// agent_id and name are in here for the same reason even though they are not
// probed: the render context overlays facts on top of both, so a custom
// `agent_id` changed what ${agent_id} resolved to in every document rendered for
// that host.
var reservedFactNames = map[string]bool{
	// Always probed.
	"hostname": true,
	"os":       true,
	"arch":     true,
	"cpus":     true,

	// Probed when the host can answer, which is the half that needed reserving.
	"fqdn":            true,
	"memory":          true,
	"ip":              true,
	"ips":             true,
	"distro":          true,
	"distro_version":  true,
	"kernel":          true,
	"virtual":         true,
	"package_manager": true,
	"init":            true,

	// Cloud identity, from the instance metadata service.
	"cloud":             true,
	"instance_id":       true,
	"instance_type":     true,
	"region":            true,
	"availability_zone": true,

	// Patch posture, opt-in but still konfig's to report.
	"pending_updates":  true,
	"security_updates": true,
	"reboot_required":  true,

	// Not facts, but they share the render context's namespace.
	"agent_id": true,
	"name":     true,
}

// Bounds on the operator half of the fact map.
//
// Facts ride every heartbeat and the full map is resent every couple of minutes,
// so an unbounded fact map is an unbounded heartbeat. Past the bus's max_payload
// the publish fails and the agent substitutes an error payload carrying no
// token, which the controlplane rejects as an invalid credential - so a runaway
// facts.d script took the host offline and logged it as an authentication
// problem. These numbers are far above any real fact and far below that cliff.
const (
	maximumFactKeyLength   = 64
	maximumFactValueLength = 1024
	maximumOperatorFacts   = 256
)

// factWarnings keeps each distinct complaint to one log line.
//
// collectFacts runs on every heartbeat, six times a minute forever. A warning
// that repeated at that rate would be noise an operator filters out, which is
// the opposite of what it is for.
var factWarnings sync.Map

func warnOnceAboutFacts(key string, message string, attributes ...any) {
	if _, seen := factWarnings.LoadOrStore(key, true); seen {
		return
	}
	slog.Warn(message, attributes...)
}

// admissibleFacts drops the operator facts konfig will not report, and says so.
//
// Dropping rather than renaming or erroring: an upgrade must not take a fleet's
// targeting out from under it by failing collection, and a fact silently
// renamed is a fact nobody can find. The log line is what makes it fixable.
func admissibleFacts(facts map[string]string) map[string]string {

	admitted := make(map[string]string, len(facts))

	// Sorted, so which facts survive a full map does not depend on Go's map
	// iteration order - otherwise a host at the cap would report a different
	// set on every heartbeat, and every heartbeat would look like a change.
	names := make([]string, 0, len(facts))
	for name := range facts {
		names = append(names, name)
	}
	sort.Strings(names)

	for _, name := range names {

		value := facts[name]

		switch {
		case reservedFactNames[name]:
			warnOnceAboutFacts("reserved:"+name,
				"a custom fact uses a name konfig reports itself, so it was dropped rather than reported; pick another name",
				slog.String("fact", name))
			continue

		case len(name) > maximumFactKeyLength:
			warnOnceAboutFacts("longkey:"+name[:maximumFactKeyLength],
				"a custom fact name is too long to report, so it was dropped",
				slog.String("fact", name[:maximumFactKeyLength]+"..."),
				slog.Int("length", len(name)),
				slog.Int("limit", maximumFactKeyLength))
			continue

		case !validFactName(name):
			warnOnceAboutFacts("badkey:"+name,
				"a custom fact name has characters a selector cannot match on, so it was dropped; use letters, digits, underscores, dots and dashes",
				slog.String("fact", name))
			continue

		case len(value) > maximumFactValueLength:
			warnOnceAboutFacts("longvalue:"+name,
				"a custom fact's value is too long to report, so it was dropped",
				slog.String("fact", name),
				slog.Int("length", len(value)),
				slog.Int("limit", maximumFactValueLength))
			continue

		case len(admitted) >= maximumOperatorFacts:
			warnOnceAboutFacts("toomany",
				"more custom facts than konfig will report, so the rest were dropped",
				slog.Int("limit", maximumOperatorFacts))
			return admitted
		}

		admitted[name] = value
	}

	return admitted
}

// validFactName accepts what a selector can name without quoting.
func validFactName(name string) bool {

	if name == "" {
		return false
	}

	return strings.IndexFunc(name, func(r rune) bool {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			return false
		case r == '_', r == '-', r == '.':
			return false
		}
		return true
	}) == -1
}
