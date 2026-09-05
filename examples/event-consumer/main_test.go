package main

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The example is documentation, so the thing worth pinning is that it still
// decodes what the controlplane actually publishes. A reader who forks this and
// finds it silently discarding every message has been given worse than nothing.
func TestHandleDecodesAPublishedEvent(t *testing.T) {

	// Exactly the shape emitEvent marshals.
	published, err := json.Marshal(types.Event{
		Id:        "e1",
		OrgId:     "none",
		Category:  "state",
		Name:      "result",
		AgentId:   "web-01",
		Data:      map[string]interface{}{"status": "failed", "error": "boom"},
		Timestamp: time.Now(),
	})
	if err != nil {
		t.Fatal(err)
	}

	var decoded types.Event
	if err := json.Unmarshal(published, &decoded); err != nil {
		t.Fatalf("the example cannot decode what the controlplane publishes: %v", err)
	}
	if decoded.Category != "state" || decoded.Name != "result" || decoded.AgentId != "web-01" {
		t.Errorf("decoded event lost fields: %+v", decoded)
	}

	// And the handler survives the whole path, including the ack on a message
	// with no reply subject (which is what a live, non-JetStream delivery is).
	handle(&nats.Msg{Subject: "events.none.state.result", Data: published})
}

// A malformed payload must not end a subscription that is otherwise working: one
// bad message on a shared subject would otherwise take down a consumer that has
// nothing to do with whatever produced it.
func TestHandleSurvivesGarbage(t *testing.T) {
	handle(&nats.Msg{Subject: "events.none.state.result", Data: []byte("{not json")})
}
