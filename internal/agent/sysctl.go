package agent

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// sysctlDropInDir is where a persisted kernel parameter is written. A variable
// rather than a constant so the converge itself - the drift check, not only the
// rendering - is testable without root.
var sysctlDropInDir = "/etc/sysctl.d"

// sysctlDropInPrefix orders konfig's drop-in against the rest of the directory.
// 90 puts it after a distribution's own defaults (10-, 50-) so a declared value
// wins them, and before 99-sysctl.conf, which is how systemd-sysctl reads
// /etc/sysctl.conf: a value an operator wrote there by hand still takes effect at
// boot, and konfig corrects it at the next converge rather than fighting the file
// for it.
const sysctlDropInPrefix = "90-konfig-"

// sysctlKeyPattern is what a kernel parameter may be spelled with. It is not
// only hygiene: the key becomes a filename, so anything outside this set is
// refused rather than rendered into a path.
var sysctlKeyPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// applySysctlResource sets a kernel parameter to the desired value, skipping
// when it already holds that value.
//
// With `persist = true` it converges two things, not one: the running value and a
// drop-in under /etc/sysctl.d that reinstates it at boot. Setting only the
// running value made konfig the source of its own drift - the parameter was
// converged, the report said so, and the next reboot silently undid it, which is
// the one kind of drift the 5-minute drift check cannot catch, because it reads
// the same runtime value the resource wrote. Both halves are checked, so a
// hand-edited drop-in and a hand-set runtime value are each drift and each
// corrected.
//
// The default stays runtime-only: a document that already declares a `sysctl`
// means what it meant before this existed.
//
// The drop-in first: a converge interrupted between the two halves should
// leave the host correct after a reboot rather than correct only until one.
// The drop-in may already have been written, so the change is not disowned
// by the failure: the report says what moved, and the error says what did
// not.
func applySysctlResource(sysctl types.Sysctl, test bool, record changeRecorder) (bool, string, error) {

	if sysctl.Value == "" {
		return false, "", fmt.Errorf("sysctl resource %q is missing a value", sysctl.Name)
	}

	persisted := false

	if sysctl.Persist {
		changed, err := convergeSysctlDropIn(sysctl, test)
		if err != nil {
			return false, "", err
		}
		if changed {
			persisted = true
			record("persisted", "", sysctlDropInPath(sysctl.Name))
		}
	}

	current := normalizeSpace(readSysctl(sysctl.Name))
	set := current != normalizeSpace(sysctl.Value)

	if !set && !persisted {
		return false, "", nil
	}

	if set {
		record("value", current, sysctl.Value)
		if !test {
			if err := runCommand("sysctl", "-w", sysctl.Name+"="+sysctl.Value); err != nil {
				// The drop-in half folded into the error rather than left in
				// the report, because runState discards the changed flag and
				// the message whenever the error is non-nil - so a sysctl whose
				// file was written and whose running value was refused reported
				// only the refusal, with nothing saying the value would apply
				// at next boot. The half with a reboot behind it was the
				// invisible one.
				if persisted {
					return persisted, "", fmt.Errorf("sysctl resource %q: %w (the drop-in in %s was already "+
						"written, so this value applies at next boot)", sysctl.Name, err, sysctlDropInDir)
				}
				return persisted, "", fmt.Errorf("sysctl resource %q: %w", sysctl.Name, err)
			}
		}
	}

	return true, sysctlMessage(set, persisted, test), nil
}

// sysctlMessage names which halves moved. A plain runtime-only change reports
// nothing, which the report renders as "changed" exactly as it did before
// persistence existed; anything involving the drop-in says so, because "the
// value was already right and the file was not" is the case an operator cannot
// otherwise tell from "changed".
func sysctlMessage(set, persisted, test bool) string {

	if !persisted {
		if test {
			return "would set"
		}
		return ""
	}

	switch {
	case set && test:
		return "would set and persist"
	case test:
		return "would persist"
	case set:
		return "set and persisted"
	default:
		return "persisted"
	}
}

// convergeSysctlDropIn ensures the /etc/sysctl.d file holding this parameter
// matches what is declared.
//
// It composes the `file` resource rather than writing bytes itself, the way
// `pkgrepo` does: that inherits the atomic write, so a systemd-sysctl run racing
// the converge can never read a half-written drop-in.
func convergeSysctlDropIn(sysctl types.Sysctl, test bool) (bool, error) {

	if !sysctlKeyPattern.MatchString(sysctlFileKey(sysctl.Name)) {
		return false, fmt.Errorf("sysctl resource %q cannot be persisted: %q is not a kernel parameter name", sysctl.Name, sysctl.Name)
	}

	path := sysctlDropInPath(sysctl.Name)

	changed, _, err := applyFileResource(types.File{
		Name:    path,
		Path:    path,
		Content: sysctlDropIn(sysctl),
		Mode:    "0644",
	}, test, func(string, string, string) {})

	return changed, err
}

// sysctlDropIn renders the drop-in's content. Pure, so what a host ends up
// holding is testable without a host.
func sysctlDropIn(sysctl types.Sysctl) string {
	return managedByKonfig + "\n" + sysctlFileKey(sysctl.Name) + " = " + sysctl.Value + "\n"
}

// sysctlDropInPath is where a parameter's drop-in lives.
func sysctlDropInPath(key string) string {
	return sysctlDropInDir + "/" + sysctlDropInPrefix + sysctlFileKey(key) + ".conf"
}

// sysctlFileKey spells a key the way a drop-in does. sysctl accepts `/` as an
// alternative separator ("net/ipv4/ip_forward" is the same parameter as
// "net.ipv4.ip_forward"), so the two spellings must resolve to one file rather
// than to two drop-ins that disagree.
func sysctlFileKey(key string) string {
	return strings.ReplaceAll(strings.TrimSpace(key), "/", ".")
}

// readSysctl returns the current value of a kernel parameter, or "" on error.
func readSysctl(key string) string {

	output, err := probeOutput("sysctl", "-n", key)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(output))
}

// normalizeSpace collapses runs of whitespace so tab- and space-separated
// multi-field sysctl values compare equal.
func normalizeSpace(value string) string {
	return strings.Join(strings.Fields(value), " ")
}
