package agent

import (
	"fmt"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applySystemdUnitResource converges a systemd unit: its file, the daemon-reload
// that makes systemd see a change to it, and the enablement and run state that
// follow.
//
// The three used to be written out by hand in every document that needed a unit
// - a `file`, a `command` running daemon-reload, a `service`, and the requisites
// ordering them - which put the one step that is easy to forget (the reload) in
// the author's hands. A unit systemd has not re-read is a host running something
// other than what its document says, and nothing reports it: the file is
// converged, the service is running, and the running one is the old one.
//
// It is deliberately systemd-only rather than routed through the service manager
// abstraction. A unit file *is* a systemd concept; pretending it converges on an
// openrc host would mean writing a file nothing reads.
func applySystemdUnitResource(unit types.SystemdUnit, test bool) (bool, string, error) {

	if unit.Name == "" {
		return false, "", fmt.Errorf("systemd_unit resource is missing a name")
	}

	ensure := unit.Ensure
	if ensure == "" {
		ensure = "present"
	}
	if ensure != "present" && ensure != "absent" {
		return false, "", fmt.Errorf("systemd_unit resource %q has invalid ensure %q", unit.Name, ensure)
	}

	if !commandExists("systemctl") {
		return false, "", fmt.Errorf("systemd_unit resource %q needs systemd, which this host does not run", unit.Name)
	}

	name := unit.UnitName()
	actions := []string{}

	if ensure == "absent" {
		return removeSystemdUnit(unit, name, test)
	}

	// The file first: enabling a unit systemd has not been told about fails, and
	// starting one whose content changed would start the old one.
	fileChanged := false
	if unit.Content != "" {
		content := unit.Content
		if !strings.HasSuffix(content, "\n") {
			content += "\n"
		}
		changed, _, err := applyFileResource(types.File{
			Name: unit.Name, Path: unit.UnitPath(), Content: content, Mode: "0644",
		}, test, noChange)
		if err != nil {
			return false, "", err
		}
		fileChanged = changed
		if changed {
			actions = append(actions, "written")
		}
	}

	// The reload has to happen before enable/start read the unit, and it is what
	// the daemon_reload default exists for: a changed unit that systemd has not
	// re-read is exactly the drift this resource closes.
	if fileChanged && unit.Reloads() && !test {
		if err := runCommand("systemctl", "daemon-reload"); err != nil {
			return true, "", fmt.Errorf("unit written but daemon-reload failed: %w", err)
		}
		actions = append(actions, "reloaded")
	} else if fileChanged && unit.Reloads() && test {
		actions = append(actions, "reloaded")
	}

	enablementChanged, enablementAction, err := convergeUnitEnablement(unit, name, test)
	if err != nil {
		return fileChanged, "", err
	}
	if enablementAction != "" {
		actions = append(actions, enablementAction)
	}

	// A unit whose file changed is restarted rather than merely started, because
	// a running unit is already "started" and would otherwise keep serving the old
	// content with the report reading unchanged.
	stateChanged, stateAction, err := convergeUnitState(unit, name, fileChanged, test)
	if err != nil {
		return fileChanged || enablementChanged, "", err
	}
	if stateAction != "" {
		actions = append(actions, stateAction)
	}

	changed := fileChanged || enablementChanged || stateChanged
	if !changed {
		return false, "", nil
	}
	return true, unitMessage(actions, test), nil
}

// removeSystemdUnit stops and disables the unit before deleting its file, in that
// order: deleting first leaves systemd running a unit it can no longer describe,
// and a later `systemctl stop` on a host that has since reloaded cannot find it.
func removeSystemdUnit(unit types.SystemdUnit, name string, test bool) (bool, string, error) {

	actions := []string{}
	changed := false

	if unitActive(name) {
		changed = true
		actions = append(actions, "stopped")
		if !test {
			if err := runCommand("systemctl", "stop", name); err != nil {
				return true, "", err
			}
		}
	}

	if unitEnabled(name) {
		changed = true
		actions = append(actions, "disabled")
		if !test {
			if err := runCommand("systemctl", "disable", name); err != nil {
				return true, "", err
			}
		}
	}

	fileChanged, _, err := applyFileResource(
		types.File{Name: unit.Name, Path: unit.UnitPath(), Ensure: "absent"}, test, noChange)
	if err != nil {
		return changed, "", err
	}
	if fileChanged {
		changed = true
		actions = append(actions, "removed")
	}

	if !changed {
		return false, "", nil
	}
	if fileChanged && unit.Reloads() && !test {
		if err := runCommand("systemctl", "daemon-reload"); err != nil {
			return true, "", fmt.Errorf("unit removed but daemon-reload failed: %w", err)
		}
		actions = append(actions, "reloaded")
	}
	return true, unitMessage(actions, test), nil
}

// convergeUnitEnablement converges boot persistence, and reports nothing when
// the document did not declare it: an unset `enabled` on a `.timer` paired with
// a oneshot `.service` is what leaves the service enabled by nothing and started
// by the timer.
func convergeUnitEnablement(unit types.SystemdUnit, name string, test bool) (bool, string, error) {

	if unit.Enabled == nil {
		return false, "", nil
	}

	want := *unit.Enabled
	if unitEnabled(name) == want {
		return false, "", nil
	}

	verb := "enable"
	past := "enabled"
	if !want {
		verb, past = "disable", "disabled"
	}
	if test {
		return true, past, nil
	}
	if err := runCommand("systemctl", verb, name); err != nil {
		return false, "", err
	}
	return true, past, nil
}

// convergeUnitState converges whether the unit runs right now.
func convergeUnitState(unit types.SystemdUnit, name string, fileChanged, test bool) (bool, string, error) {

	if unit.State == "" {
		return false, "", nil
	}

	active := unitActive(name)

	switch unit.State {
	case "started":
		// Already running, and nothing about it changed: leave it alone.
		if active && !fileChanged {
			return false, "", nil
		}
		verb, past := "start", "started"
		if active {
			// The file moved under a running unit, so restarting is what actually
			// applies the change. Reported as a restart, since that is a moment of
			// downtime an operator reading the report should see.
			verb, past = "restart", "restarted"
		}
		if test {
			return true, past, nil
		}
		if err := runCommand("systemctl", verb, name); err != nil {
			return false, "", err
		}
		return true, past, nil

	case "stopped":
		if !active {
			return false, "", nil
		}
		if test {
			return true, "stopped", nil
		}
		if err := runCommand("systemctl", "stop", name); err != nil {
			return false, "", err
		}
		return true, "stopped", nil

	default:
		return false, "", fmt.Errorf("systemd_unit resource %q has invalid state %q (want started or stopped)", unit.Name, unit.State)
	}
}

// unitActive reports whether systemd currently runs the unit.
func unitActive(name string) bool {
	return probeSucceeds("systemctl", "is-active", "--quiet", name)
}

// unitEnabled reports whether the unit starts at boot.
//
// The exit code alone is not enough: `is-enabled` exits non-zero for `static`
// and `indirect` too, which are units that have no enablement to converge rather
// than units that are off. Treating those as disabled would have konfig run
// `systemctl enable` against them on every converge, fail, and report a change
// that never happened - the same trap the `service` resource's enablement
// classification exists to avoid.
func unitEnabled(name string) bool {

	output, _ := probeCombined("systemctl", "is-enabled", name)
	return unitEnablementWord(strings.TrimSpace(string(output)))
}

// unitEnablementWord classifies what `systemctl is-enabled` printed. Split out
// from the probe so the classification - the part that is easy to get wrong and
// impossible to see going wrong - is testable without a systemd to run against.
func unitEnablementWord(word string) bool {

	switch word {
	// Genuinely enabled, or enabled by something other than a symlink konfig
	// could add: `static` has no [Install] section, `indirect` is enabled through
	// another unit, `generated`/`transient` are systemd's own. All of them are
	// satisfied rather than off, because running `systemctl enable` against them
	// fails and would report a change on every converge.
	case "enabled", "enabled-runtime", "static", "indirect", "alias", "generated", "transient":
		return true
	default:
		return false
	}
}

// unitMessage renders what happened, in the order it happened.
func unitMessage(actions []string, test bool) string {

	if len(actions) == 0 {
		return ""
	}
	if test {
		return "would be " + strings.Join(actions, ", ")
	}
	return strings.Join(actions, ", ")
}
