package reactor

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
)

// The cooldown backstop must allow the first converge/run per reactor+agent and
// suppress a rapid repeat, while keeping distinct reactors and agents independent.
func TestAllowReactorFireCooldown(t *testing.T) {

	engine := NewEngine(nil, audit.NewRecorder(nil), nil)

	if !engine.Allow("r1", "a1") {
		t.Fatal("first fire should be allowed")
	}
	if engine.Allow("r1", "a1") {
		t.Error("second fire within cooldown should be suppressed")
	}
	if !engine.Allow("r1", "a2") {
		t.Error("a different agent should fire independently")
	}
	if !engine.Allow("r2", "a1") {
		t.Error("a different reactor should fire independently")
	}
}

func TestReactorWebhookFires(t *testing.T) {

	received := make(chan []byte, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		received <- body
	}))
	defer server.Close()

	engine := NewEngine(nil, audit.NewRecorder(nil), nil)
	reactor := types.Reactor{Name: "hook", Action: types.ReactorActionWebhook, WebhookURL: server.URL}
	event := &types.Event{Category: "beacon", Name: "service_down", AgentId: "web-1"}

	engine.PostWebhook(reactor, event)

	select {
	case body := <-received:
		var got types.Event
		if err := json.Unmarshal(body, &got); err != nil {
			t.Fatalf("webhook body not an event: %v", err)
		}
		if got.Name != "service_down" || got.AgentId != "web-1" {
			t.Errorf("webhook received %+v, want the service_down event for web-1", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("webhook was not called")
	}
}
