// Package panics keeps a panic on a background goroutine from ending the
// process.
//
// net/http recovers panics on the goroutine serving a request, so an API handler
// that dereferences a nil pointer returns a broken response and the server keeps
// running. Nothing does that for a goroutine started with `go`, and the
// controlplane starts about thirty of them: drift workers, reactor fires, SSH
// converges, orchestration steps, the schedule loop. Every one of those runs
// code that parses data an agent sent - reports, facts, converge output - so the
// input that reaches them is the input the fleet decides to send.
//
// A panic in any of them took down the controlplane, and with it the control
// loop for every host. One malformed report was enough. Guard turns that into a
// logged error on one goroutine, which is the same trade net/http already makes
// for the handler path.
//
// It is deliberately not a retry, a restart, or a supervisor. A recovered panic
// means the work that goroutine was doing did not happen, and the caller finds
// out the way it would have anyway: a task that never reports lands in the
// timeout sweep, a sweep that dies is run again on the next tick.
package panics

import (
	"fmt"
	"log/slog"
	"runtime/debug"
)

// Guard recovers a panic on the current goroutine and logs it with a label
// naming the work that was lost. Deferred first in any function running on a
// goroutine nothing is waiting on:
//
//	go func() {
//	    defer panics.Guard("drift sweep")
//	    ...
//	}()
//
// The stack is captured because the log line is the only record that will ever
// exist of this failure - there is no crash, no core, and no request to trace.
func Guard(label string) {
	recovered := recover()
	if recovered == nil {
		return
	}

	slog.Error("recovered a panic on a background goroutine",
		slog.String("work", label),
		slog.String("panic", fmt.Sprint(recovered)),
		slog.String("stack", string(debug.Stack())))
}

// Go starts fn on a new goroutine with Guard already deferred, for the spawn
// sites that would otherwise be `go func() { defer panics.Guard(...); f() }()`.
func Go(label string, fn func()) {
	go func() {
		defer Guard(label)
		fn()
	}()
}
