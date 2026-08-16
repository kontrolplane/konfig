//go:build !unix

package agent

import "os/exec"

// killWholeGroup is a no-op where process groups are not available. konfig
// releases a linux and darwin agent only (windows is a deliberate non-goal), so
// this exists to keep `go build` honest on other platforms rather than to
// support them: a timeout there kills the direct child and relies on WaitDelay,
// which is the behaviour every platform had before.
func killWholeGroup(command *exec.Cmd) {}
