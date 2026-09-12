package controlplane

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

// heartbeatFixture is a controlplane with no authentication database, so every
// agent is admitted into the unassigned organisation, and with the ask for facts
// captured instead of published.
func heartbeatFixture(t *testing.T) (*Controlplane, *[]string) {
	t.Helper()

	cp := NewControlplane(storage.NewFake(), busPlaceholder())

	asked := []string{}
	original := publishFactsRequest
	publishFactsRequest = func(_ *messagebus.MessageBus, agentId string) error {
		asked = append(asked, agentId)
		return nil
	}
	t.Cleanup(func() { publishFactsRequest = original })

	return cp, &asked
}

func beat(agentId string, facts map[string]string, carry bool) *types.Message {

	payload := map[string]interface{}{
		"name":         agentId,
		"token":        "",
		"facts_hash":   types.FactsFingerprint(facts),
		"facts_sender": 1,
	}
	if carry {
		carried := map[string]interface{}{}
		for key, value := range facts {
			carried[key] = value
		}
		payload["facts"] = carried
	}

	return &types.Message{
		Type:      types.MessageTypeHeartbeat,
		AgentId:   agentId,
		Payload:   types.MustPayload(payload),
		Timestamp: time.Now(),
	}
}

// The regression: an agent the controlplane has never seen beats with only a
// fingerprint, because it already sent its facts once - to a controlplane that
// refused the beat, no organisation holding its token yet. Nothing can be
// written from a hash alone, so the only way the host ever appears is if the
// controlplane asks for the map. Without the ask it waits out the agent's
// two-minute resend window, which is what made `make stack.up.github` look like
// it no longer registers its agents.
func TestHeartbeatAsksAnUnknownAgentForItsFacts(t *testing.T) {

	cp, asked := heartbeatFixture(t)
	facts := map[string]string{"role": "application"}

	cp.handleHeartbeat(t.Context(), beat("web-01", facts, false))

	if _, err := cp.storage.GetAgent(t.Context(), "web-01"); err == nil {
		t.Error("an agent was created from a fingerprint alone, with no facts to create it from")
	}
	if len(*asked) != 1 || (*asked)[0] != "web-01" {
		t.Fatalf("facts requested from %v, want exactly [web-01]: nothing else can register this host", *asked)
	}

	// And the answer registers it, which is the round trip the window replaces.
	cp.handleHeartbeat(t.Context(), beat("web-01", facts, true))

	agent, err := cp.storage.GetAgent(t.Context(), "web-01")
	if err != nil {
		t.Fatalf("the answered request did not register the agent: %v", err)
	}
	if agent.Facts["role"] != "application" {
		t.Errorf("facts = %v, want the map the agent sent", agent.Facts)
	}
}

// The steady state stays silent: a known agent whose fingerprint matches what is
// stored is recorded as alive and nothing is asked of it. An ask on every beat
// would undo the write the fingerprint exists to avoid.
func TestHeartbeatAsksNothingWhenTheFingerprintMatches(t *testing.T) {

	cp, asked := heartbeatFixture(t)
	facts := map[string]string{"role": "application"}

	cp.handleHeartbeat(t.Context(), beat("web-01", facts, true))
	cp.handleHeartbeat(t.Context(), beat("web-01", facts, false))

	if len(*asked) != 0 {
		t.Errorf("facts requested %d times from an agent that is up to date", len(*asked))
	}

	agent, err := cp.storage.GetAgent(t.Context(), "web-01")
	if err != nil {
		t.Fatalf("agent missing after its own beats: %v", err)
	}
	if agent.Status != types.AgentStatusOnline {
		t.Errorf("status = %q, want the beat to have recorded liveness", agent.Status)
	}
}

// A fingerprint that disagrees with what is stored means the two differ and the
// difference cannot be seen. Liveness is still recorded, and the map is asked
// for rather than waited for.
func TestHeartbeatAsksWhenTheFingerprintDisagrees(t *testing.T) {

	cp, asked := heartbeatFixture(t)

	cp.handleHeartbeat(t.Context(), beat("web-01", map[string]string{"role": "application"}, true))
	cp.handleHeartbeat(t.Context(), beat("web-01", map[string]string{"role": "database"}, false))

	if len(*asked) != 1 {
		t.Fatalf("facts requested %d times, want once: the controlplane cannot reconcile a difference it cannot see", len(*asked))
	}

	agent, _ := cp.storage.GetAgent(t.Context(), "web-01")
	if agent.Facts["role"] != "application" {
		t.Errorf("facts = %v, want the stored map untouched until the real one arrives", agent.Facts)
	}
}

// An agent whose organisation moved under it - a token rebound to the
// organisation a first sign-in created, which is exactly the compose fleet's
// path - cannot be moved on a fingerprint either.
func TestHeartbeatAsksWhenTheOrganisationMoved(t *testing.T) {

	cp, asked := heartbeatFixture(t)
	facts := map[string]string{"role": "application"}

	cp.storage.CreateAgent(t.Context(), &types.Agent{
		Id:             "web-01",
		Name:           "web-01",
		Status:         types.AgentStatusOnline,
		LastSeen:       time.Now(),
		Facts:          facts,
		OrganisationId: uuid.New(),
	})

	cp.handleHeartbeat(t.Context(), beat("web-01", facts, false))

	if len(*asked) != 1 {
		t.Fatalf("facts requested %d times, want once: the move cannot be settled without them", len(*asked))
	}
}

// An older agent sends no facts_sender and always carries its facts, so it must
// keep being handled exactly as before: registered from its beat, and never
// asked for what it already sent.
func TestHeartbeatFromAnAgentWithoutTheFingerprintProtocol(t *testing.T) {

	cp, asked := heartbeatFixture(t)

	cp.handleHeartbeat(t.Context(), &types.Message{
		Type:    types.MessageTypeHeartbeat,
		AgentId: "web-01",
		Payload: types.MustPayload(map[string]interface{}{
			"name":  "web-01",
			"token": "",
			"facts": map[string]interface{}{"role": "application"},
		}),
		Timestamp: time.Now(),
	})

	if _, err := cp.storage.GetAgent(t.Context(), "web-01"); err != nil {
		t.Fatalf("an agent on the old protocol was not registered: %v", err)
	}
	if len(*asked) != 0 {
		t.Errorf("facts requested from an agent that sends them on every beat")
	}
}
