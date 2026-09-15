package reactor

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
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

// A webhook URL is a capability, not an address.
//
// hooks.slack.com/services/T.../B.../<secret> is postable by anyone holding it,
// and Discord and Teams are the same shape. It was written to the log in full on
// every failed delivery, at error, once per retry - so a flaky endpoint wrote the
// credential repeatedly. Scheme and host say where a delivery went, which is what
// an operator needs; the path is what lets somebody else send one.
func TestAFailedWebhookDoesNotLogItsCapability(t *testing.T) {

	const capability = "T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX"

	safe := safeWebhookURL("https://hooks.slack.com/services/" + capability)
	if strings.Contains(safe, capability) {
		t.Errorf("safeWebhookURL kept the secret path: %q", safe)
	}
	if safe != "https://hooks.slack.com" {
		t.Errorf("safeWebhookURL = %q, want the scheme and host", safe)
	}

	// Dropping the attribute is not enough on its own: net/http wraps every
	// transport failure in a *url.Error whose message embeds the full request
	// URL, so the credential travelled in the error beside the field that no
	// longer carried it.
	wrapped := &url.Error{
		Op:  "Post",
		URL: "https://hooks.slack.com/services/" + capability,
		Err: errors.New("dial tcp: connection refused"),
	}
	if unwrapped := safeWebhookError(wrapped).Error(); strings.Contains(unwrapped, capability) {
		t.Errorf("safeWebhookError kept the secret in the message: %q", unwrapped)
	}

	// An error that is not a *url.Error is passed through unchanged, or the
	// reason for the failure would be lost along with the URL.
	plain := errors.New("something else entirely")
	if safeWebhookError(plain) != plain {
		t.Error("safeWebhookError rewrote an error that carried no URL")
	}
}
