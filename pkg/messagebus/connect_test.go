package messagebus

import (
	"sync/atomic"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
)

// The connection options are the difference between riding out a broker restart
// and going deaf forever, so they are asserted rather than trusted: the library's
// defaults (60 attempts, no handlers) are what left an agent alive, heartbeating,
// and receiving nothing after a two-minute NATS outage.
//
// Unlimited retries without jitter is a synchronised fleet-wide retry,
// which is how a broker comes back up and immediately falls over again.
// Every handler that turns silence into a log line.
func TestConnectOptionsSurviveAnOutage(t *testing.T) {

	var closing atomic.Bool
	var options nats.Options
	for _, apply := range connectOptions("konfig-test", &closing) {
		if err := apply(&options); err != nil {
			t.Fatalf("applying an option: %v", err)
		}
	}

	if options.Name != "konfig-test" {
		t.Errorf("Name = %q, want the client name to reach the broker", options.Name)
	}
	if options.MaxReconnect != -1 {
		t.Errorf("MaxReconnect = %d, want -1 (retry forever)", options.MaxReconnect)
	}
	if options.ReconnectWait <= 0 {
		t.Errorf("ReconnectWait = %v, want a wait between attempts", options.ReconnectWait)
	}
	if options.CustomReconnectDelayCB == nil && options.ReconnectJitter <= 0 {
		t.Error("no reconnect jitter: every agent would retry on the same tick")
	}
	if options.ReconnectBufSize <= 0 {
		t.Error("ReconnectBufSize = 0, want publishes buffered across a short reconnect")
	}

	if options.DisconnectedErrCB == nil {
		t.Error("no disconnect handler: an outage would start silently")
	}
	if options.ReconnectedCB == nil {
		t.Error("no reconnect handler: recovery would be as quiet as the outage")
	}
	if options.ClosedCB == nil {
		t.Error("no closed handler: a dead connection would keep the process alive")
	}
	if options.AsyncErrorCB == nil {
		t.Error("no async error handler: a slow consumer would drop messages silently")
	}
}

// A closed connection is unrecoverable in-process, so the handler must end the
// process rather than leave it up and deaf. The exit is a variable so the decision
// can be observed without taking the test binary with it.
func TestClosedHandlerExits(t *testing.T) {

	var closing atomic.Bool
	var options nats.Options
	for _, apply := range connectOptions("konfig-test", &closing) {
		if err := apply(&options); err != nil {
			t.Fatalf("applying an option: %v", err)
		}
	}

	exited := make(chan struct{})
	original := exitClosed
	exitClosed = func() { close(exited) }
	t.Cleanup(func() { exitClosed = original })

	options.ClosedCB(nil)

	select {
	case <-exited:
	case <-time.After(time.Second):
		t.Fatal("the closed handler did not exit the process")
	}
}

// And a close this process asked for is not an outage.
//
// Both meanings arrive through the same callback, and treating them alike made a
// deliberate shutdown exit 1: `Close()` during a graceful stop reported failure,
// and in tests it killed the test binary outright - which is how `internal/controlplane`
// spent eleven days reporting FAIL with no test name attached to explain it.
//
// What Close() does before it closes the connection.
func TestClosedHandlerDoesNotExitOnADeliberateClose(t *testing.T) {

	var closing atomic.Bool
	var options nats.Options
	for _, apply := range connectOptions("konfig-test", &closing) {
		if err := apply(&options); err != nil {
			t.Fatalf("applying an option: %v", err)
		}
	}

	exited := make(chan struct{})
	original := exitClosed
	exitClosed = func() { close(exited) }
	t.Cleanup(func() { exitClosed = original })

	closing.Store(true)
	options.ClosedCB(nil)

	select {
	case <-exited:
		t.Fatal("a deliberate close exited the process")
	case <-time.After(100 * time.Millisecond):
	}
}
