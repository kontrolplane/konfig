package main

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

// ponytail: apk/apt/dnf/yum cover the common Linux hosts; add more managers here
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
		Name:   stringField(payload, "name"),
		Ensure: stringField(payload, "ensure"),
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
		if installed {
			return false, "", nil
		}
		if test {
			return true, "would install", nil
		}
		if err = manager.refreshIndex(); err != nil {
			return false, "", err
		}
		err = manager.run(manager.install, pkg.Name)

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
func (m packageManager) packageInstalled(name string) (bool, error) {

	switch m.binary {
	case "apk":
		// `apk info -e <pkg>` prints the name and exits 0 when installed.
		output, _ := exec.Command(m.binary, "info", "-e", name).Output()
		return strings.TrimSpace(string(output)) != "", nil

	case "apt-get":
		// dpkg-query exits 0 for any package it merely knows about (a package
		// left in the "un"/config-files state after a removed or interrupted
		// install still has a status entry), so the exit code alone reports such
		// packages as installed and konfig never (re)installs them. Check the
		// actual status instead.
		output, _ := exec.Command("dpkg-query", "-W", "-f", "${Status}", name).Output()
		return dpkgStatusInstalled(string(output)), nil

	default:
		// rpm-based hosts: `rpm -q <pkg>` exits 0 when installed.
		err := exec.Command("rpm", "-q", name).Run()
		return err == nil, nil
	}
}

// refreshIndex refreshes the package index (e.g. `apt-get update`) when the
// manager needs it, so an install can find packages on a minimal base image. A
// manager with no refresh args is a no-op.
func (m packageManager) refreshIndex() error {

	if len(m.refresh) == 0 {
		return nil
	}

	command := exec.Command(m.binary, m.refresh...)
	output, err := command.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %v: %s", m.binary, strings.Join(m.refresh, " "), err, strings.TrimSpace(string(output)))
	}

	return nil
}

// run executes a package-manager subcommand (install/remove) for the package.
func (m packageManager) run(subcommand []string, name string) error {

	args := append(append([]string{}, subcommand...), name)

	command := exec.Command(m.binary, args...)
	output, err := command.CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %v: %s", m.binary, strings.Join(args, " "), err, strings.TrimSpace(string(output)))
	}

	return nil
}
