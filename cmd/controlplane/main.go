// Command controlplane is konfig's central server: it stores what each machine
// should look like, renders that state per host, and dispatches it to agents
// over NATS.
//
// Everything it does lives in internal/controlplane. This file exists only to be
// a package main, so that the controlplane's own code can be imported and tested
// against a public surface rather than only from inside itself.
package main

import (
	"os"

	"github.com/kontrolplane/konfig/internal/controlplane"
)

func main() {
	os.Exit(controlplane.Run())
}
