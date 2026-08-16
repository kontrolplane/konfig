package agent

import (
	"fmt"
	"os"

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

	if _, err := runCommandOutput("sh", "-c", command.Run); err != nil {
		return false, "", err
	}

	return true, "ran", nil
}

// runGuard runs a guard command and reports whether it succeeded (exit 0).
//
// Bounded like the command it guards rather than like konfig's own probes: the
// operator wrote both, so a guard that shells out to something slow is their
// call, and only a guard that never returns is a problem.
func runGuard(command string) bool {
	_, err := runCommandOutput("sh", "-c", command)
	return err == nil
}
