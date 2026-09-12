package controlplane

import (
	"database/sql"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/sshexec"
)

// The splay has to be deterministic, not random: the same agent must land in the
// same slot every sweep, or its converges jitter around and its cadence becomes
// unpredictable. Random would re-spread the fleet on every tick.
//
// A zero or negative interval is the "drift check disabled" configuration
// reaching here by accident; it must not divide by zero.
func TestDriftSplayIsStablePerAgent(t *testing.T) {

	const interval = 5 * time.Minute

	first := driftSplay("web-01", interval)
	if first != driftSplay("web-01", interval) {
		t.Error("the same agent got two different slots")
	}
	if first < 0 || first >= interval {
		t.Errorf("slot %v is outside the interval", first)
	}
	if got := driftSplay("web-01", 0); got != 0 {
		t.Errorf("slot for a zero interval = %v, want 0", got)
	}
}

// The point of the splay: a fleet's converges spread across the interval rather
// than landing in one burst. With 200 agents over 5 minutes, no single minute
// should hold anything close to all of them.
//
// The old behaviour put 200 in one bucket and 0 in the rest.
func TestDriftSplaySpreadsAFleet(t *testing.T) {

	const interval = 5 * time.Minute
	buckets := make([]int, 5)

	for i := 0; i < 200; i++ {
		slot := driftSplay("agent-"+uuid.NewString(), interval)
		buckets[int(slot/time.Minute)]++
	}

	for minute, count := range buckets {
		if count == 0 {
			t.Errorf("minute %d got no agents at all: the spread is not covering the interval", minute)
		}
		if count > 120 {
			t.Errorf("minute %d got %d of 200 agents: that is a burst, not a spread", minute, count)
		}
	}
}

// The gate. An ssh converge needs a key, a known_hosts file and an applier
// binary to push; without them the sweep must sit out entirely rather than fill
// the log with failures no operator can act on from the sweep's side. These are
// the same conditions matchingSSHHosts checks before including hosts in an
// operator's run, which is what keeps the two from disagreeing about whether
// agentless converge is available.
//
// A database and ssh config but no applier binary: converge is the one ssh
// function that needs the binary, so this must still be closed. And memory
// mode, where there are no organisations to scope an inventory to.
func TestSSHDriftSweepIsGatedOnBeingAbleToConverge(t *testing.T) {

	cp := &Controlplane{}
	if cp.sshConvergeReady() {
		t.Error("an unconfigured controlplane reported that it can converge over ssh")
	}

	cp = &Controlplane{authDB: &sql.DB{}, config: Config{SSH: sshexec.Config{
		PrivateKeyPath: "/etc/konfig/ssh_key", KnownHostsPath: "/etc/konfig/known_hosts",
	}}}
	if cp.sshConvergeReady() {
		t.Error("a controlplane with no applier binary reported that it can converge over ssh")
	}

	cp.config.ApplierBinaryPath = "/opt/konfig/konfig-agent"
	if !cp.sshConvergeReady() {
		t.Error("a fully configured controlplane reported that it cannot converge over ssh")
	}

	cp.authDB = nil
	if cp.sshConvergeReady() {
		t.Error("memory mode reported that it can converge over ssh")
	}
}

// An unready controlplane must return rather than query, so the sweep is free on
// every deployment that does not use agentless at all - which is most of them.
//
// A nil authDB would panic on a query; reaching one is the failure.
func TestSSHSweepsReturnWithoutADatabaseCall(t *testing.T) {

	cp := &Controlplane{config: Config{DriftInterval: time.Minute}}
	cp.sshDriftSweep(t.Context())
	cp.convergeOrganisationSSH(t.Context(), uuid.New())
}

// An inventory host takes the same deterministic splay an agent does, keyed on
// the same string its task is recorded under. Sharing the key matters: it is what
// makes a host's converge cadence as predictable as an agent's, and it is what
// stops a host and an agent of the same name colliding into one slot.
//
// The prefix is load-bearing: an agent named web-01 and an inventory host
// named web-01 are different hosts and must not share a slot.
func TestSSHHostsSplayLikeAgents(t *testing.T) {

	interval := 5 * time.Minute

	first := driftSplay("ssh:web-01", interval)
	if first != driftSplay("ssh:web-01", interval) {
		t.Error("an ssh host's slot moved between sweeps")
	}
	if first >= interval {
		t.Errorf("slot %v is outside the interval %v", first, interval)
	}
	if first == driftSplay("web-01", interval) {
		t.Error("an ssh host and a same-named agent landed in the same slot")
	}
}
