package agent

import (
	"fmt"

	"github.com/kontrolplane/konfig/pkg/types"
)

// applyCommandResource runs a command resource. It reports changed=true only
// when the command actually ran. In test mode it reports what would happen
// without running anything.
//
// The guards are not evaluated here. They are hoisted onto every kind and
// evaluated once by runState, which is what makes "a satisfied guard is an
// unchanged no-op, never a skip" one rule rather than sixteen.
//
// This function used to carry its own copy, because types.Command shadowed the
// embedded Requisites' guard fields and the runner therefore saw none for a
// command. That produced a visibly doubled verdict - the runner wrapped an
// already-shaped message into "unchanged (unchanged (creates exists))" - and
// meant the duplicate was load-bearing: removing it would have un-guarded every
// command in the fleet without failing a test. The shadowing is gone, so this
// is too.
//
// A command with no guard at all still runs on every converge, by design. That
// is the escape hatch's contract, and `konfig validate` warns about it.
func applyCommandResource(command types.Command, test bool) (bool, string, error) {

	if command.Run == "" {
		return false, "", fmt.Errorf("cmd resource %q is missing a run command", command.Name)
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
