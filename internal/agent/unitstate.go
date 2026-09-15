package agent

import (
	"strings"
	"sync"
)

// unitStateCache answers "is it running" and "is it enabled" from one systemctl
// call per unit per converge.
//
// Both questions used to fork their own process: `is-active --quiet` and then
// `is-enabled`, each a spawn plus a dbus round trip to PID 1. That is two per
// `service`, two per `systemd_unit`, and four for a document that names the same
// unit as both - which is why `service` was the second most expensive kind on the
// live fleet at a 6ms median against `file`'s 0ms, and why a document with fifty
// services spent a second or two per converge asking systemd things it had
// already been told.
//
// `systemctl show` answers both at once, and LoadState distinguishes a unit that
// does not exist from one that could not be read - which the exit-code probes
// could not, since both came back as a bare false.
//
// Scoped to a converge, for the same reason the package index is: a run that
// starts a service must see it started.
type unitStateCache struct {
	mu      sync.Mutex
	entries map[string]unitState
}

// unitState is what one `systemctl show` said about a unit.
type unitState struct {
	active     string
	unitFile   string
	load       string
	unreadable bool
}

var convergeUnits = &unitStateCache{}

func (c *unitStateCache) reset() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries = nil
}

// invalidate forgets one unit, after something in this run changed it.
func (c *unitStateCache) invalidate(name string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.entries, name)
}

// get reads a unit's state, running systemctl at most once per unit per converge.
func (c *unitStateCache) get(name string) unitState {

	c.mu.Lock()
	defer c.mu.Unlock()

	if state, ok := c.entries[name]; ok {
		return state
	}

	// --value gives one line per property in the order asked for, with no
	// `Property=` prefix, so the parse is positional and needs no splitting on
	// `=` - which a unit description containing one would break.
	output, err := probeOutput("systemctl", "show", "-p", "ActiveState,UnitFileState,LoadState", "--value", name)

	state := unitState{unreadable: err != nil}
	if err == nil {
		lines := strings.Split(strings.TrimRight(string(output), "\n"), "\n")
		for index, line := range lines {
			value := strings.TrimSpace(line)
			switch index {
			case 0:
				state.active = value
			case 1:
				state.unitFile = value
			case 2:
				state.load = value
			}
		}
	}

	if c.entries == nil {
		c.entries = map[string]unitState{}
	}
	c.entries[name] = state
	return state
}

// running reports whether the unit is active, and whether that could be
// established at all.
//
// The second return is the fix for a probe that failed open. probeSucceeds
// returned a bare bool, so "inactive", "no such unit", a dbus timeout and a
// thirty-second probe kill were indistinguishable - and all read as "not
// running". For `ensure: running` konfig then issued a start against a wedged
// systemd; for `ensure: stopped` it reported unchanged about a service that was
// in fact running, which is real drift reported clean.
func (c *unitStateCache) running(name string) (active bool, known bool) {

	state := c.get(name)
	if state.unreadable || state.active == "" {
		return false, false
	}
	// A unit systemd has never heard of is not running, and that is a real
	// answer rather than a failure to get one.
	if state.load == "not-found" {
		return false, true
	}
	return state.active == "active" || state.active == "activating" || state.active == "reloading", true
}

// enablement classifies the unit's boot persistence from the same call.
//
// `systemctl show` reports the raw unit-file state, which does not resolve the
// `alias` and `indirect` that `is-enabled` does, and is empty rather than an
// error for a unit it cannot describe. So the classifier is given what show
// produced, and anything it cannot name falls back to `is-enabled` - one extra
// fork, on the units where the cheap answer was not good enough, rather than on
// every unit every time.
func (c *unitStateCache) enablement(name string) serviceEnablement {

	state := c.get(name)
	if !state.unreadable && state.unitFile != "" {
		if classified := classifySystemdEnablement(state.unitFile); classified.known {
			return classified
		}
	}

	output, _ := probeCombined("systemctl", "is-enabled", name)
	return classifySystemdEnablement(strings.TrimSpace(string(output)))
}
