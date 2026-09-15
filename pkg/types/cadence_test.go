package types

import "testing"

// The margin has to clear the worst case, not the average.
//
// A beat is the interval plus up to the full jitter, so the worst-case gap
// between two beats is interval+jitter and not interval. Sized against three of
// those because the controlplane's ingest queue blocks rather than drops, which
// makes a late beat the normal symptom of load rather than a lost one.
func TestTheOfflineWindowClearsThreeWorstCaseBeats(t *testing.T) {

	worst := HeartbeatInterval + HeartbeatJitter

	if AgentOfflineAfter < HeartbeatBeatsBeforeOffline*worst {
		t.Fatalf("AgentOfflineAfter %v is under %d worst-case beats (%v): a healthy agent flaps offline "+
			"under load, and an offline agent is excluded from the drift sweep",
			AgentOfflineAfter, HeartbeatBeatsBeforeOffline, HeartbeatBeatsBeforeOffline*worst)
	}

	// The other direction matters too, which is why this is a band rather than
	// a floor: a window far above the beat leaves a genuinely dead host in the
	// fleet, so fan-outs wait for it to time out instead of skipping it.
	if AgentOfflineAfter > 6*worst {
		t.Errorf("AgentOfflineAfter %v is over six beats (%v): a dead host stays in the fleet and every "+
			"fan-out pays its timeout rather than stepping over it",
			AgentOfflineAfter, 6*worst)
	}
}

// Jitter is a fraction of the interval, not a multiple: past that the beat rate
// itself becomes the thing that varies, and the derivation above stops
// describing the beat an operator would measure.
func TestTheJitterStaysASpread(t *testing.T) {
	if HeartbeatJitter >= HeartbeatInterval {
		t.Errorf("HeartbeatJitter %v is not smaller than HeartbeatInterval %v", HeartbeatJitter, HeartbeatInterval)
	}
}
