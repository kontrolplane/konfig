package main

import (
	"fmt"
	"os/exec"
	"strings"
)

// runCommand runs a command and returns an error that includes the combined
// output on failure, so state reports carry the tool's own message.
func runCommand(name string, args ...string) error {

	output, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %s: %v: %s", name, strings.Join(args, " "), err, strings.TrimSpace(string(output)))
	}

	return nil
}

// commandExists reports whether a binary is on the host's PATH.
func commandExists(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}
