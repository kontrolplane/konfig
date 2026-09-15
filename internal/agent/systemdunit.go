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
// The order is forced. The file comes first, because enabling a unit systemd has
// not been told about fails and starting one whose content changed would start
// the old one. The reload comes next, before enable or start read the unit, and
// is what the daemon_reload default exists for: a changed unit systemd has not
// re-read is exactly the drift this resource closes. A unit whose file changed
// is then restarted rather than merely started, because a running unit is
// already started and would otherwise keep serving the old content with the
// report reading unchanged. A declaration this host cannot enforce is reported
// as the no-op it is, with the reason.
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

	if fileChanged && unit.Reloads() && !test {
		if err := runCommand("systemctl", "daemon-reload"); err != nil {
			return true, "", fmt.Errorf("unit written but daemon-reload failed: %w", err)
		}
		actions = append(actions, "reloaded")
	} else if fileChanged && unit.Reloads() && test {
		actions = append(actions, "reloaded")
	}

	enablementChanged, enablementAction, note, err := convergeUnitEnablement(unit, name, unitEnablement(name), test)
	if err != nil {
		return fileChanged, "", err
	}
	if enablementAction != "" {
		actions = append(actions, enablementAction)
	}

	stateChanged, stateAction, err := convergeUnitState(unit, name, fileChanged, test)
	if err != nil {
		return fileChanged || enablementChanged, "", err
	}
	if stateAction != "" {
		actions = append(actions, stateAction)
	}

	changed := fileChanged || enablementChanged || stateChanged
	if !changed {
		return false, note, nil
	}
	return true, withNote(unitMessage(actions, test), note), nil
}

// removeSystemdUnit stops and disables the unit before deleting its file, in that
// order: deleting first leaves systemd running a unit it can no longer describe,
// and a later `systemctl stop` on a host that has since reloaded cannot find it.
//
// Only what can actually be disabled: `systemctl disable` against a static
// unit does nothing, and reporting it as a change would be a converge that
// claims to have removed an enablement symlink that never existed.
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

	if state := unitEnablement(name); state.enabled && state.changeable {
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
//
// It returns a note alongside the action: a declaration this host cannot enforce
// - `enabled = true` on a `static` unit - is a no-op that has to say so, or an
// operator reads "unchanged" as "konfig is enforcing this" when nothing is. See
// enablementDecision.
// The host's reported enablement is passed in rather than read here, so the
// decision - the part that has to be right - is testable without a systemd to run
// against, and the exec stays at the one call site that has a real unit name.
func convergeUnitEnablement(unit types.SystemdUnit, name string, state serviceEnablement, test bool) (bool, string, string, error) {

	want, declared := unit.BootPersistent()

	// An undeclared `enabled` is silence, not a request for disabled, and it has
	// to be answered before the decision table is consulted.
	//
	// enablementDecision cannot answer this for us, because `service` reaches it
	// with declared=false meaning something different: an unset `enabled` on a
	// running service is an *implication* that the service should come back after
	// a reboot, which is converged but not worth failing over. A `systemd_unit`
	// converges its two halves independently by design, so silence here means
	// leave that half alone - and conflating the two is what made a document
	// managing only a unit's content run `systemctl disable` against sshd.
	if !declared {
		return false, "", "", nil
	}

	action, note, err := enablementDecision("systemd_unit", unit.Name, want, declared, state)
	if err != nil || action == "" {
		return false, "", note, err
	}

	past := "enabled"
	if action == "disable" {
		past = "disabled"
	}
	if test {
		return true, past, note, nil
	}
	if err := runCommand("systemctl", action, name); err != nil {
		return false, "", note, err
	}
	return true, past, note, nil
}

// convergeUnitState converges whether the unit runs right now.
//
// Already running, and nothing about it changed: leave it alone. The file
// moved under a running unit, so restarting is what actually applies the
// change. Reported as a restart, since that is a moment of downtime an
// operator reading the report should see.
func convergeUnitState(unit types.SystemdUnit, name string, fileChanged, test bool) (bool, string, error) {

	if unit.State == "" {
		return false, "", nil
	}

	active := unitActive(name)

	switch unit.State {
	case "started":
		if active && !fileChanged {
			return false, "", nil
		}
		verb, past := "start", "started"
		if active {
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

// unitEnablement reads what the host says about a unit's boot persistence.
//
// The exit code alone is not enough: `is-enabled` exits non-zero for `static`
// and `indirect` too, which are units that have no enablement to converge rather
// than units that are off. This used to be its own reduce-it-to-a-bool copy of
// the classification the `service` resource already had, which is how the two
// kinds came to disagree about a masked unit and how a `static` one could be
// reported as satisfied with nothing said. One classification, two kinds.
func unitEnablement(name string) serviceEnablement {

	output, _ := probeCombined("systemctl", "is-enabled", name)
	return classifySystemdEnablement(strings.TrimSpace(string(output)))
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
