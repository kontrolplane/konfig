package main

import (
	"fmt"
	"os/exec"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applySysctlResource sets a kernel parameter to the desired value, skipping
// when it already holds that value.
//
// ponytail: sets the running value only; add sysctl.d persistence when a reboot
// needs to keep it.
func applySysctlResource(sysctl types.Sysctl, test bool) (bool, string, error) {

	if sysctl.Value == "" {
		return false, "", fmt.Errorf("sysctl resource %q is missing a value", sysctl.Name)
	}

	if normalizeSpace(readSysctl(sysctl.Name)) == normalizeSpace(sysctl.Value) {
		return false, "", nil
	}

	if test {
		return true, "would set", nil
	}

	if err := runCommand("sysctl", "-w", sysctl.Name+"="+sysctl.Value); err != nil {
		return false, "", err
	}

	return true, "", nil
}

// readSysctl returns the current value of a kernel parameter, or "" on error.
func readSysctl(key string) string {

	output, err := exec.Command("sysctl", "-n", key).Output()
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
