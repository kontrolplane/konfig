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

	// The embedded zone database. Schedules are matched against this process's
	// local clock, and a scratch container has no /usr/share/zoneinfo: without
	// this, setting TZ=Europe/Amsterdam fails to load and Go falls back to UTC
	// with nothing logged, so a fleet's "0 3 * * *" patch window silently runs at
	// 04:00 local in winter and 05:00 in summer. Embedding it costs about 450KB
	// and makes TZ mean what it says on every base image, rather than only the
	// ones somebody remembered to apk-add tzdata into.
	_ "time/tzdata"

	"github.com/kontrolplane/konfig/internal/controlplane"
)

func main() {
	os.Exit(controlplane.Run())
}
