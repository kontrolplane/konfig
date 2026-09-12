package agent

import (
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
