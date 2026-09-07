// Command console serves konfig's web console: the built client bundle, plus
// the single-page-app fallback and cache rules it needs from whatever serves it.
//
// Everything it does lives in internal/console. This file exists only to be a
// package main, so that the console's own code can be imported and tested
// against a public surface rather than only from inside itself.
package main

import (
	"os"

	"github.com/kontrolplane/konfig/internal/console"
)

func main() {
	os.Exit(console.Run())
}
