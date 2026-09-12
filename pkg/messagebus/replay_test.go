package messagebus

import (
	"os"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// TestReplayEvents publishes events to a JetStream-enabled NATS and replays
// them, checking the last N come back oldest-first and the org subject filter
// applies. Gated on KONFIG_TEST_NATS_URL (a server started with -js).
//
//	docker run -d --rm -p 42422:4222 nats:2.11-alpine -js
//	KONFIG_TEST_NATS_URL=nats://localhost:42422 go test ./pkg/messagebus -run TestReplayEvents -v
//
// A unique org so repeated runs against the same server do not see each
// other's events through the org subject filter. Oldest-first: the last
// three of a..e are c, d, e.
func TestReplayEvents(t *testing.T) {

	url := os.Getenv("KONFIG_TEST_NATS_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_NATS_URL (a JetStream-enabled NATS) to run")
	}

	mb, err := NewMessageBus(url)
	if err != nil {
		t.Fatal(err)
	}
	defer mb.Close()

	// The stream is the controlplane's to create, so a test that replays from it
	// has to ask for it the way the controlplane does.
	mb.EnsureEventStream()

	if mb.js == nil {
		t.Fatal("JetStream was not available on the test server (start NATS with -js)")
	}

	org := "replay-" + time.Now().Format("150405.000")
	for i := 0; i < 5; i++ {
		event := &types.Event{OrgId: org, Category: "job", Name: "returned", AgentId: string(rune('a' + i))}
		if err := mb.PublishEvent(event); err != nil {
			t.Fatal(err)
		}
	}

	pattern := "events." + org + ".>"
	past, err := mb.ReplayEvents(pattern, 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(past) != 3 {
		t.Fatalf("expected the last 3 events, got %d", len(past))
	}
	if past[0].AgentId != "c" || past[2].AgentId != "e" {
		t.Fatalf("replay out of order: %q..%q", past[0].AgentId, past[2].AgentId)
	}
}
