//go:build unix

package agent

import (
	"os/exec"
	"syscall"
)

// killWholeGroup makes a command's deadline reach the processes it started.
//
// exec.CommandContext kills the process it launched and nothing else, so
// `sh -c "long-running-thing"` only dies at the top: the shell forks its child,
// the child inherits the pipes konfig is reading, and killing the shell leaves
// the real work running on the managed host. konfig then reports a timeout while
// the command it says it stopped carries on - and blocks for the full WaitDelay
// first, because the surviving grandchild still holds stdout open.
//
// Putting the command in its own process group and killing the group closes
// both halves: the work actually stops, and the wait returns at the deadline
// instead of ten seconds later.
//
// SIGKILL rather than SIGTERM, deliberately. This path is only reached once the
// deadline has already passed - the command has had its full budget - and a
// graceful signal here would mean a second timeout to bound.
func killWholeGroup(command *exec.Cmd) {

	command.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}

	command.Cancel = func() error {
		if command.Process == nil {
			return nil
		}
		// Negative pid addresses the group. Setpgid above makes the child its own
		// group leader, so the group id is the child's pid and nothing outside
		// this command is in it.
		if err := syscall.Kill(-command.Process.Pid, syscall.SIGKILL); err != nil {
			// The group may already be gone, which is not a failure to report:
			// fall back to the single process so cancellation still happens.
			return command.Process.Kill()
		}
		return nil
	}
}
