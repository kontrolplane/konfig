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
	if mb.js == nil {
		t.Fatal("JetStream was not available on the test server (start NATS with -js)")
	}

	// A unique org so repeated runs against the same server do not see each
	// other's events through the org subject filter.
	org := "replay-" + time.Now().Format("150405.000")
	for i := 0; i < 5; i++ {
		event := &types.Event{OrgID: org, Category: "job", Name: "returned", AgentID: string(rune('a' + i))}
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
	// Oldest-first: the last three of a..e are c, d, e.
	if past[0].AgentID != "c" || past[2].AgentID != "e" {
		t.Fatalf("replay out of order: %q..%q", past[0].AgentID, past[2].AgentID)
	}
}
