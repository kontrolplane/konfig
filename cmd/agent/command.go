package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyCommandResource runs a command resource, honouring its guards for
// idempotency. It reports changed=true only when the command actually ran. In
// test mode it reports what would happen without running anything.
func applyCommandResource(command types.Command, test bool) (bool, string, error) {

	if command.Run == "" {
		return false, "", fmt.Errorf("cmd resource %q is missing a run command", command.Name)
	}

	// Guards decide whether the command needs to run at all. A satisfied guard
	// means the desired state already holds, so this is an unchanged no-op (not a
	// skip, which is reserved for a resource blocked by a failed requisite).
	if command.Creates != "" {
		if _, err := os.Stat(command.Creates); err == nil {
			return false, "unchanged (creates exists)", nil
		}
	}
	if command.Unless != "" && runGuard(command.Unless) {
		return false, "unchanged (unless)", nil
	}
	if command.OnlyIf != "" && !runGuard(command.OnlyIf) {
		return false, "unchanged (only_if)", nil
	}

	if test {
		return true, "would run", nil
	}

	output, err := exec.Command("sh", "-c", command.Run).CombinedOutput()
	if err != nil {
		return false, "", fmt.Errorf("%v: %s", err, strings.TrimSpace(string(output)))
	}

	return true, "ran", nil
}

// runGuard runs a guard command and reports whether it succeeded (exit 0).
func runGuard(command string) bool {
	return exec.Command("sh", "-c", command).Run() == nil
}
