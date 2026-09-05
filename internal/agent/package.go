package agent

import (
	"fmt"
	"os/exec"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// packageManager describes how to query and change packages for one family of
// package managers, so the same check-then-apply logic works across distros.
type packageManager struct {
	binary      string
	isInstalled []string // args to check a package; exit 0 means installed
	install     []string
	remove      []string
	refresh     []string // args to refresh the package index before an install (empty = none)
}

// note: apk/apt/dnf/yum cover the common Linux hosts; add more managers here
// when a target needs one. apt/apk refresh the index before installing because
// minimal base images ship with empty package lists (a bare `apt-get install`
// then reports "Unable to locate package"); dnf/yum refresh their metadata on
// demand, so they need no explicit refresh.
var packageManagers = []packageManager{
	{binary: "apk", isInstalled: []string{"info", "-e"}, install: []string{"add"}, remove: []string{"del"}, refresh: []string{"update"}},
	{binary: "apt-get", isInstalled: []string{}, install: []string{"install", "-y"}, remove: []string{"remove", "-y"}, refresh: []string{"update"}},
	{binary: "dnf", isInstalled: []string{}, install: []string{"install", "-y"}, remove: []string{"remove", "-y"}},
	{binary: "yum", isInstalled: []string{}, install: []string{"install", "-y"}, remove: []string{"remove", "-y"}},
}

// applyPackage converges a package described by an ad-hoc task payload.
func applyPackage(payload map[string]interface{}) (string, error) {

	pkg := types.Package{
		Name:    stringField(payload, "name"),
		Ensure:  stringField(payload, "ensure"),
		Version: stringField(payload, "version"),
	}

	changed, message, err := applyPackageResource(pkg, false)
	if err != nil {
		return "", err
	}
	if message != "" {
		return message, nil
	}
	return changedWord(changed), nil
}

// applyPackageResource converges a package to its desired ensure state (present
// or absent) using whichever package manager the host provides. It checks the
// current state first, and in test mode reports without changing anything.
// An unpinned package is satisfied by being installed at all; a pinned one has
// to be the declared version, so an out-of-band upgrade is drift like any other
// and a downgrade is converged back. The version already on the host is read
// only for a pinned package that is installed, since an unpinned converge
// should cost no extra process and there is nothing to compare against before a
// first install. A pin is checked after the fact rather than assumed: see
// confirmVersion.
func applyPackageResource(pkg types.Package, test bool) (bool, string, error) {

	if pkg.Name == "" {
		return false, "", fmt.Errorf("package resource is missing a name")
	}

	ensure := pkg.Ensure
	if ensure == "" {
		ensure = "present"
	}

	manager, err := detectPackageManager()
	if err != nil {
		return false, "", err
	}

	installed, err := manager.packageInstalled(pkg.Name)
	if err != nil {
		return false, "", err
	}

	switch ensure {
	case "present":
		if installed && pkg.Version == "" {
			return false, "", nil
		}

		current := ""
		if installed {
			version, known := manager.installedVersion(pkg.Name)
			if known && versionSatisfied(version, pkg.Version) {
				return false, "", nil
			}
			current = version
		}

		if test {
			if pkg.Version == "" {
				return true, "would install", nil
			}
			return true, "would install " + pkg.Version, nil
		}
		if err = manager.refreshIndex(); err != nil {
			return false, "", err
		}
		if err = manager.run(manager.install, manager.target(pkg.Name, pkg.Version)); err != nil {
			return false, "", err
		}
		if pkg.Version == "" {
			return true, "", nil
		}
		message, err := manager.confirmVersion(pkg, current)
		if err != nil {
			return false, "", err
		}
		return true, message, nil

	case "absent":
		if !installed {
			return false, "", nil
		}
		if test {
			return true, "would remove", nil
		}
		err = manager.run(manager.remove, pkg.Name)

	default:
		return false, "", fmt.Errorf("package resource has invalid ensure %q", ensure)
	}
	if err != nil {
		return false, "", err
	}

	return true, "", nil
}

// confirmVersion re-reads the installed version after a pinned install and
// reports what actually landed.
//
// This exists to turn one specific failure into an error instead of a silent
// loop: a version the host spells differently from the declaration (a missing
// epoch, a mirror that no longer carries the exact build) leaves the package
// installed at a version that never satisfies the pin, so every converge from
// then on reinstalls it and reports "changed" forever. Failing the resource once,
// with both strings in the message, is what makes that fixable.
//
// The install succeeded and this host's manager will not tell us what it
// landed on. Report the change rather than inventing a version.
func (m packageManager) confirmVersion(pkg types.Package, previous string) (string, error) {

	current, known := m.installedVersion(pkg.Name)
	if !known {
		return "installed " + pkg.Version, nil
	}
	if !versionSatisfied(current, pkg.Version) {
		return "", fmt.Errorf("package %q installed as %q, which does not satisfy the declared version %q: declare the version the way %s spells it", pkg.Name, current, pkg.Version, m.binary)
	}
	if previous != "" {
		return "installed " + current + " (was " + previous + ")", nil
	}
	return "installed " + current, nil
}

// versionSatisfied reports whether an installed version satisfies a declared
// one. Exact equality, plus two allowances for the parts of a version string the
// packager owns rather than the declaration:
//
//   - a release suffix, so a declared "1.24.0" is satisfied by "1.24.0-1~deb12u1"
//     or "1.24.0-1.el9"; the boundary is required, so "1.24.05" does not match
//   - a dpkg epoch, so a declared "2.4.1" is satisfied by "1:2.4.1-3" without
//     every declaration having to carry an epoch it did not choose
func versionSatisfied(installed, declared string) bool {

	installed = strings.TrimSpace(installed)
	declared = strings.TrimSpace(declared)
	if declared == "" {
		return installed != ""
	}

	candidates := []string{installed}
	if epoch := strings.Index(installed, ":"); epoch >= 0 {
		candidates = append(candidates, installed[epoch+1:])
	}

	for _, candidate := range candidates {
		if candidate == declared || strings.HasPrefix(candidate, declared+"-") {
			return true
		}
	}

	return false
}

// target is the package argument for an install: bare when no version is
// declared, and pinned the way this manager spells a pin.
//
// apt and apk both take name=version. dnf/yum take an NEVRA-ish
// name-version; `dnf install nginx-1.24.0` resolves to that build.
func (m packageManager) target(name, version string) string {

	version = strings.TrimSpace(version)
	if version == "" {
		return name
	}

	switch m.binary {
	case "apt-get", "apk":
		return name + "=" + version
	default:
		return name + "-" + version
	}
}

// installedVersion reports the version of an installed package, and whether the
// host's manager could be read at all. It is only called for a pinned package,
// so an unpinned converge costs no extra process.
// Each manager is asked in its own spelling. `apk info -v -e` prints
// "<name>-<version>-r<rev>", and the name is the part konfig already knows, so
// what remains after it is the version. One dpkg-query call carries the status
// and the version together, so a package in a config-files state cannot report
// the version it used to have. rpm prints the version and release, which is
// what a declared version is compared against (see versionSatisfied).
func (m packageManager) installedVersion(name string) (string, bool) {

	switch m.binary {
	case "apk":
		output, err := probeOutput(m.binary, "info", "-v", "-e", name)
		if err != nil {
			return "", false
		}
		line := strings.TrimSpace(string(output))
		if line == "" {
			return "", false
		}
		return strings.TrimPrefix(line, name+"-"), true

	case "apt-get":
		output, err := probeOutput("dpkg-query", "-W", "-f", "${Status}\t${Version}", name)
		if err != nil {
			return "", false
		}
		status, version, found := strings.Cut(string(output), "\t")
		if !found || !dpkgStatusInstalled(status) {
			return "", false
		}
		return strings.TrimSpace(version), true

	default:
		output, err := probeOutput("rpm", "-q", "--queryformat", "%{VERSION}-%{RELEASE}", name)
		if err != nil {
			return "", false
		}
		version := strings.TrimSpace(string(output))
		if version == "" {
			return "", false
		}
		return version, true
	}
}

// detectPackageManager returns the first supported package manager found on the
// host's PATH.
func detectPackageManager() (packageManager, error) {

	for _, manager := range packageManagers {
		_, err := exec.LookPath(manager.binary)
		if err == nil {
			return manager, nil
		}
	}

	return packageManager{}, fmt.Errorf("no supported package manager found")
}

// dpkgStatusInstalled reports whether a dpkg-query "${Status}" line means the
// package is actually installed. dpkg tracks packages it only knows about
// ("unknown ok not-installed") or has removed but kept config for ("deinstall
// ok config-files"), and an interrupted install leaves "install ok unpacked" /
// "half-configured"; only "install ok installed" is fully present.
func dpkgStatusInstalled(status string) bool {
	return strings.TrimSpace(status) == "install ok installed"
}

// packageInstalled reports whether the named package is currently installed.
// `apk info -e` prints the name and exits 0 when installed, and `rpm -q` exits
// 0 when installed. dpkg is the exception: dpkg-query exits 0 for any package
// it merely knows about, and a package left in an "un" or config-files state
// after a removed or interrupted install still has a status entry, so the exit
// code alone would report it installed and konfig would never reinstall it. The
// actual status is checked instead.
func (m packageManager) packageInstalled(name string) (bool, error) {

	switch m.binary {
	case "apk":
		output, _ := probeOutput(m.binary, "info", "-e", name)
		return strings.TrimSpace(string(output)) != "", nil

	case "apt-get":
		output, _ := probeOutput("dpkg-query", "-W", "-f", "${Status}", name)
		return dpkgStatusInstalled(string(output)), nil

	default:
		return probeSucceeds("rpm", "-q", name), nil
	}
}

// refreshIndex refreshes the package index (e.g. `apt-get update`) when the
// manager needs it, so an install can find packages on a minimal base image. A
// manager with no refresh args is a no-op.
func (m packageManager) refreshIndex() error {

	if len(m.refresh) == 0 {
		return nil
	}

	return runCommand(m.binary, m.refresh...)
}

// run executes a package-manager subcommand (install/remove) for the package.
func (m packageManager) run(subcommand []string, name string) error {

	args := append(append([]string{}, subcommand...), name)

	return runCommand(m.binary, args...)
}
