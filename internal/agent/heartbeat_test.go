package agent

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The steady state the fingerprint exists for: the first beat carries the whole
// map, and the ones after it carry only the hash.
func TestHeartbeatSendsFactsOnceThenOnlyTheFingerprint(t *testing.T) {

	agent := NewAgent("web-01", "web-01", staticToken("token"), nil)

	first := agent.heartbeatPayload(false)
	if _, carried := first["facts"]; !carried {
		t.Fatal("the first beat of a fresh process must carry facts: registration cannot wait for a resend window")
	}
	if first["facts_sender"] != factsSenderVersion {
		t.Errorf("facts_sender = %v, want %d so the controlplane can tell a delta from an agent with no facts", first["facts_sender"], factsSenderVersion)
	}
	if hash, _ := first["facts_hash"].(string); hash == "" {
		t.Error("no facts_hash: the controlplane has nothing to compare against")
	}

	second := agent.heartbeatPayload(false)
	if _, carried := second["facts"]; carried {
		t.Error("facts re-sent on an unchanged beat: the fingerprint is doing nothing")
	}
	if second["facts_hash"] != first["facts_hash"] {
		t.Error("the fingerprint moved while the facts did not")
	}
}

// The regression this covers: an agent whose beats were refused - no
// organisation held its token, because nobody had signed in yet - believes the
// controlplane has facts it never kept. It cannot learn otherwise from a
// published beat, so the controlplane asks, and the ask has to be answered in
// full rather than waiting out factsResendInterval. Before this, the agents of
// `make stack.up.github` were absent from the console for up to two minutes
// after the sign-in that claimed their token.
func TestHeartbeatResendsFactsWhenTheControlplaneAsks(t *testing.T) {

	agent := NewAgent("web-01", "web-01", staticToken("token"), nil)

	agent.heartbeatPayload(false)

	forced := agent.heartbeatPayload(true)
	if _, carried := forced["facts"]; !carried {
		t.Fatal("a facts_request went unanswered: the agent stays invisible until its resend window elapses")
	}
}

// The resend window itself: unchanged facts travel again once it has passed, so
// a controlplane that lost them - a restore, a hand-deleted row - is corrected
// without anything having to notice.
func TestHeartbeatResendsFactsAfterTheWindow(t *testing.T) {

	agent := NewAgent("web-01", "web-01", staticToken("token"), nil)

	agent.heartbeatPayload(false)

	agent.factsMutex.Lock()
	agent.sentAt = time.Now().Add(-factsResendInterval - time.Second)
	agent.factsMutex.Unlock()

	resent := agent.heartbeatPayload(false)
	if _, carried := resent["facts"]; !carried {
		t.Error("facts never resent: a controlplane whose facts drifted would stay wrong forever")
	}
}

// Changed facts travel on the next beat, window or no window.
func TestHeartbeatSendsFactsWhenTheyChange(t *testing.T) {

	agent := NewAgent("web-01", "web-01", staticToken("token"), nil)

	agent.heartbeatPayload(false)

	agent.factsMutex.Lock()
	agent.sentFingerprint = types.FactsFingerprint(map[string]string{"role": "something-else"})
	agent.factsMutex.Unlock()

	changed := agent.heartbeatPayload(false)
	if _, carried := changed["facts"]; !carried {
		t.Error("a changed fact did not travel: targeting would stay stale until the resend window")
	}
}

// staticToken is the token source a test wants: fixed, because these tests are
// about what is sent rather than about enrolment swapping the credential
// underneath it.
func staticToken(token string) func() string {
	return func() string { return token }
}

// A heartbeat has to survive the trip to the controlplane, carrying a token it
// can actually be authenticated by.
//
// Every other test here reads the payload map directly, which is why none of
// them caught this: the token became a func() string so that a credential
// issued after startup would be used, and one of the three places that read it
// kept `a.token` where it meant `a.token()`. A map[string]interface{} takes a
// func perfectly happily, so it compiled, and it only failed at json.Marshal -
// inside a helper that was returning an error payload silently. Every heartbeat
// in the fleet went out with no token, every one was rejected as
// unauthenticated, and every agent went offline with nothing in any log saying
// why.
//
// So this asserts the payload through the encoding, which is the only place the
// mistake was visible.
func TestAHeartbeatEncodesWithAUsableToken(t *testing.T) {

	agent := NewAgent("web-01", "web-01", staticToken("a-credential"), nil)

	encoded := types.MustPayload(agent.heartbeatPayload(true))

	decoded := map[string]interface{}{}
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatalf("the heartbeat payload does not encode: %v", err)
	}

	if got, _ := decoded["token"].(string); got != "a-credential" {
		t.Errorf("token = %v, want the agent's credential: the controlplane rejects a beat it cannot authenticate", decoded["token"])
	}
	if got, _ := decoded["name"].(string); got != "web-01" {
		t.Errorf("name = %v, want the agent's name", decoded["name"])
	}
	if _, carried := decoded["facts"]; !carried {
		t.Error("a forced beat carried no facts once encoded")
	}
	if _, isError := decoded["error"]; isError {
		t.Error("the payload encoded to an error, which is what a func in the map produces")
	}
}

// The register message is the other place the token travels, and it is what
// admits a host to the fleet at all.
func TestARegistrationEncodesWithAUsableToken(t *testing.T) {

	agent := NewAgent("web-01", "web-01", staticToken("a-credential"), nil)

	encoded := types.MustPayload(map[string]interface{}{
		"name":  agent.name,
		"token": agent.token(),
		"facts": collectFacts(),
	})

	decoded := map[string]interface{}{}
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatalf("the registration payload does not encode: %v", err)
	}
	if got, _ := decoded["token"].(string); got != "a-credential" {
		t.Errorf("token = %v, want the agent's credential", decoded["token"])
	}
}
