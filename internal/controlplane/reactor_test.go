package controlplane

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The cooldown backstop must allow the first converge/run per reactor+agent and
// suppress a rapid repeat, while keeping distinct reactors and agents independent.
func TestAllowReactorFireCooldown(t *testing.T) {

	cp := &Controlplane{}

	if !cp.allowReactorFire("r1", "a1") {
		t.Fatal("first fire should be allowed")
	}
	if cp.allowReactorFire("r1", "a1") {
		t.Error("second fire within cooldown should be suppressed")
	}
	if !cp.allowReactorFire("r1", "a2") {
		t.Error("a different agent should fire independently")
	}
	if !cp.allowReactorFire("r2", "a1") {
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

	cp := &Controlplane{}
	reactor := types.Reactor{Name: "hook", Action: types.ReactorActionWebhook, WebhookURL: server.URL}
	event := &types.Event{Category: "beacon", Name: "service_down", AgentId: "web-1"}

	cp.postReactorWebhook(reactor, event)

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
