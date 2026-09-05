// Command konfig is the konfig CLI: it inspects the fleet, runs commands across
// it, and validates, plans and seals configuration before it is committed.
//
// Everything it does lives in internal/cli. This file exists only to be a
// package main, so that the CLI's own code can be imported and driven by a test
// the way a user drives it.
package main

import (
	"os"

	"github.com/kontrolplane/konfig/internal/cli"
)

func main() {
	os.Exit(cli.Run(os.Args[1:]))
}
