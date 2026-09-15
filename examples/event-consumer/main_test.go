package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The example is documentation, so the thing worth pinning is that it still
// decodes what the controlplane actually publishes. A reader who forks this and
// finds it silently discarding every message has been given worse than nothing.
//
// Exactly the shape emitEvent marshals. And the handler survives the whole
// path, including the ack on a message with no reply subject (which is what
// a live, non-JetStream delivery is).
func TestHandleDecodesAPublishedEvent(t *testing.T) {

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
	if decoded.OrgId != "none" {
		t.Errorf("decoded event lost the organisation, which is what makes the stream multi-tenant: %+v", decoded)
	}

	handle(&nats.Msg{Subject: "events.none.state.result", Data: published})
}

// A malformed payload must not end a subscription that is otherwise working: one
// bad message on a shared subject would otherwise take down a consumer that has
// nothing to do with whatever produced it.
func TestHandleSurvivesGarbage(t *testing.T) {
	handle(&nats.Msg{Subject: "events.none.state.result", Data: []byte("{not json")})
}

// Org scoping is the one piece of the subject grammar a reader is most likely to
// get wrong, and getting it wrong on a multi-tenant deployment means either
// reading every other organisation's fleet or reading nothing at all. Neither
// announces itself.
func TestSubjectForScopesToAnOrganisation(t *testing.T) {

	cases := []struct {
		name    string
		org     string
		subject string
		want    string
	}{
		{"no org is the whole fleet", "", "", "events.>"},
		{"an org scopes to its own tree", "org-1", "", "events.org-1.>"},
		{"auth off publishes under none", "none", "", "events.none.>"},
		{"an explicit subject wins", "org-1", "events.*.state.result", "events.*.state.result"},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			if got := subjectFor(test.org, test.subject); got != test.want {
				t.Errorf("subjectFor(%q, %q) = %q, want %q", test.org, test.subject, got, test.want)
			}
		})
	}
}

// The url is the one place a password appears in this process, and the failure
// to connect is the line most likely to be pasted into an issue.
func TestRedactURLHidesTheBusPassword(t *testing.T) {

	redacted := redactURL("nats://controlplane:hunter2@localhost:4222")
	if strings.Contains(redacted, "hunter2") {
		t.Errorf("the bus password survived redaction: %s", redacted)
	}
	if !strings.Contains(redacted, "localhost:4222") {
		t.Errorf("redaction lost the address, which is the useful half: %s", redacted)
	}

	if plain := redactURL("nats://localhost:4222"); plain != "nats://localhost:4222" {
		t.Errorf("a url with no credentials was rewritten: %s", plain)
	}
}
