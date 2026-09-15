package types

import "time"

// The heartbeat and the window it is judged against, together, because they are
// one decision taken in two binaries.
//
// They lived as unexported constants in internal/agent and internal/controlplane
// with nothing able to see both at once, and the margin between them was 2.31
// beats: an agent survived losing one and not two. That is thin enough that a
// slow database - where the ingest queue blocks rather than drops, on purpose -
// makes healthy agents cross the line under exactly the load that caused it.
//
// The sharper failure is what it does to a load fix. An operator whose ingest
// is saturated at several thousand agents reaches for the heartbeat interval,
// which is the obvious knob; raising it silently marks the whole fleet offline,
// because the offline window did not move with it. And an offline agent is
// excluded from the drift sweep, so the load fix becomes a fleet-wide converge
// outage that presents as a network problem.
//
// Deriving one from the other is what stops that. Both packages already import
// this one.
const (
	// HeartbeatInterval is the base period between an agent's heartbeats.
	HeartbeatInterval = 10 * time.Second

	// HeartbeatJitter spreads the fleet across the interval, so agents that
	// started or reconnected together do not beat on the same tick. Each
	// interval is the base plus a random fraction of this.
	HeartbeatJitter = 3 * time.Second

	// HeartbeatBeatsBeforeOffline is how many beats an agent may lose before
	// the controlplane calls it offline.
	//
	// Three rather than two. The ingest queue blocks rather than drops, so a
	// beat is late under load rather than absent - and a fleet that flaps
	// offline under load is the failure this margin is sized against, not a
	// dead host noticed nine seconds later.
	HeartbeatBeatsBeforeOffline = 3

	// AgentOfflineAfter is how long the controlplane waits before calling an
	// agent offline. Derived, not chosen.
	AgentOfflineAfter = HeartbeatBeatsBeforeOffline * (HeartbeatInterval + HeartbeatJitter)
)
