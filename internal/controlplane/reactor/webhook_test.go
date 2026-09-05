package reactor

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/kontrolplane/konfig/internal/controlplane/audit"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The response status used to be ignored entirely, so a sink returning 500 was
// indistinguishable from success: konfig's flagship pattern - beacon fires,
// reactor answers, webhook tells someone - ended at a POST nobody checked.
func TestWebhookRetriesAServerError(t *testing.T) {

	var attempts int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Fail twice, then succeed: a sink restarting, which is the case a retry
		// is actually for.
		if atomic.AddInt32(&attempts, 1) < 3 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	engine := NewEngine(nil, audit.NewRecorder(nil), nil)
	engine.PostWebhook(
		types.Reactor{Name: "page-oncall", WebhookURL: server.URL},
		&types.Event{Category: "beacon", Name: "service_down"},
	)

	if got := atomic.LoadInt32(&attempts); got != 3 {
		t.Errorf("attempts = %d, want 3 (two failures then a success)", got)
	}
}

// A 4xx is the sink rejecting this event: sending it again delivers the same
// thing to the same refusal, so only 5xx and transport failures are retried.
func TestWebhookDoesNotRetryARejection(t *testing.T) {

	var attempts int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&attempts, 1)
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()

	engine := NewEngine(nil, audit.NewRecorder(nil), nil)
	engine.PostWebhook(types.Reactor{Name: "bad-payload", WebhookURL: server.URL}, &types.Event{})

	if got := atomic.LoadInt32(&attempts); got != 1 {
		t.Errorf("attempts = %d, want 1: a rejection is not retried", got)
	}
}

// A signature lets a receiver tell an event from konfig apart from anything else
// that can reach its URL, and it has to cover the exact bytes sent rather than a
// re-serialisation of them.
func TestWebhookSignsTheExactBody(t *testing.T) {

	const secret = "shared-secret"
	t.Setenv(SignatureEnv, secret)

	type received struct {
		signature string
		body      []byte
	}
	got := make(chan received, 1)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		got <- received{signature: r.Header.Get("X-Konfig-Signature"), body: body}
	}))
	defer server.Close()

	engine := NewEngine(nil, audit.NewRecorder(nil), nil)
	engine.PostWebhook(
		types.Reactor{Name: "signed", WebhookURL: server.URL},
		&types.Event{Category: "beacon", Name: "disk_high"},
	)

	delivery := <-got
	if !strings.HasPrefix(delivery.signature, "sha256=") {
		t.Fatalf("signature = %q, want a sha256= prefix", delivery.signature)
	}

	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write(delivery.body)
	want := "sha256=" + hex.EncodeToString(mac.Sum(nil))
	if delivery.signature != want {
		t.Errorf("signature does not verify against the body received")
	}
}

// Unsigned is the existing behaviour and stays the default: a deployment that
// never configured a secret must not start sending a header its receiver would
// have to be taught to ignore.
func TestWebhookIsUnsignedWithoutASecret(t *testing.T) {

	t.Setenv(SignatureEnv, "")

	got := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got <- r.Header.Get("X-Konfig-Signature")
	}))
	defer server.Close()

	engine := NewEngine(nil, audit.NewRecorder(nil), nil)
	engine.PostWebhook(types.Reactor{Name: "plain", WebhookURL: server.URL}, &types.Event{})

	if signature := <-got; signature != "" {
		t.Errorf("signature = %q, want none when no secret is configured", signature)
	}
}
