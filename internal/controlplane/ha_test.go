package controlplane

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

// Emitting must not block on the bus. Ingest runs on one NATS callback, and a
// JetStream publish is a round trip, so an inline publish put a broker RTT in
// front of every heartbeat and result the fleet sent.
func TestEmitEventDoesNotBlockIngest(t *testing.T) {

	cp := NewControlplane(nil, nil)
	// A bus-less controlplane returns before queueing, so give it a queue and no
	// drain: what is under test is that emitting stays non-blocking when nothing
	// is consuming.
	cp.events = make(chan *types.Event, 2)
	cp.messageBus = busPlaceholder()

	done := make(chan struct{})
	go func() {
		// More events than the queue holds: the overflow must be dropped, not waited on.
		for i := 0; i < 50; i++ {
			cp.emitEvent("agent", "registered", "a1", uuid.New(), nil)
		}
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("emitEvent blocked once the queue was full: ingest is behind the bus again")
	}

	if len(cp.events) != cap(cp.events) {
		t.Errorf("queue holds %d, want it full at %d", len(cp.events), cap(cp.events))
	}
}

// busPlaceholder is a non-nil *MessageBus that is never published to: emitEvent
// checks the field for nil before queueing, and this test is about the queue.
func busPlaceholder() *messagebus.MessageBus {
	return &messagebus.MessageBus{}
}
