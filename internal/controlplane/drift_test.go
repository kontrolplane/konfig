package controlplane

import (
	"database/sql"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/sshexec"

	"github.com/kontrolplane/konfig/internal/storage"
	"github.com/kontrolplane/konfig/pkg/types"
)

// The splay has to be deterministic, not random: the same agent must land in the
// same slot every sweep, or its converges jitter around and its cadence becomes
// unpredictable. Random would re-spread the fleet on every tick.
func TestDriftSplayIsStablePerAgent(t *testing.T) {

	const interval = 5 * time.Minute

	first := driftSplay("web-01", interval)
	if first != driftSplay("web-01", interval) {
		t.Error("the same agent got two different slots")
	}
	if first < 0 || first >= interval {
		t.Errorf("slot %v is outside the interval", first)
	}
	// A zero or negative interval is the "drift check disabled" configuration
	// reaching here by accident; it must not divide by zero.
	if got := driftSplay("web-01", 0); got != 0 {
		t.Errorf("slot for a zero interval = %v, want 0", got)
	}
}

// The point of the splay: a fleet's converges spread across the interval rather
// than landing in one burst. With 200 agents over 5 minutes, no single minute
// should hold anything close to all of them.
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
		// The old behaviour put 200 in one bucket and 0 in the rest.
		if count > 120 {
			t.Errorf("minute %d got %d of 200 agents: that is a burst, not a spread", minute, count)
		}
	}
}

// The sweep cache is what stops 1000 agents in one organisation from making 1000
// identical profile queries. It must be off outside a sweep, so a converge
// triggered by a git sync or a reactor always reads live configuration.
func TestConfigCacheIsOffOutsideASweep(t *testing.T) {

	cp := NewControlplane(storage.NewFake(), nil)

	if cp.configCache != nil {
		t.Error("a cache is installed before any sweep has started")
	}

	cp.installConfigCache()
	if cp.configCache == nil {
		t.Error("the sweep did not install a cache")
	}

	cp.dropConfigCache()
	if cp.configCache != nil {
		t.Error("the cache outlived the sweep")
	}
}

// And a config write during a sweep drops it, so a converge that follows a git
// sync reads what the sync wrote rather than what the sweep read minutes before.
func TestConfigCacheIsInvalidatedByAWrite(t *testing.T) {

	cp := NewControlplane(storage.NewFake(), nil)
	cp.installConfigCache()
	t.Cleanup(cp.dropConfigCache)

	organisationId := uuid.New()
	cached := cp.configCache
	cached.profiles[organisationId] = []types.Profile{{Name: "stale"}}

	cp.invalidateConfigCache()

	if cp.configCache == cached {
		t.Fatal("the cache survived a config write")
	}
	if len(cp.configCache.profiles) != 0 {
		t.Errorf("the replacement cache is not empty: %+v", cp.configCache.profiles)
	}
	// Still installed, though: a write mid-sweep invalidates what was read, it
	// does not turn caching off for the rest of the sweep.
	if cp.configCache == nil {
		t.Error("invalidation removed the cache instead of emptying it")
	}
}

// A cache with no database behind it must not answer "this organisation has no
// profiles". That empty slice renders an empty desired state, and an empty
// desired state dispatched to a fleet is an unconfigure: every file, package and
// service the organisation declares, gone, because a database was unreachable.
// The render path drops the converge on an error, so this has to be one.
func TestConfigCacheWithoutADatabaseErrorsRatherThanReportingNoConfig(t *testing.T) {

	cache := newConfigCache(nil)

	profiles, err := cache.listProfiles(uuid.New())
	if err == nil {
		t.Error("no database reported as no profiles, which would unconfigure the fleet")
	}
	if profiles != nil {
		t.Errorf("profiles returned alongside the error: %+v", profiles)
	}

	values, err := cache.listValues(uuid.New())
	if err == nil {
		t.Error("no database reported as no values")
	}
	if values != nil {
		t.Errorf("values returned alongside the error: %+v", values)
	}
}

// Every agent in a sweep reads the same cached configuration concurrently, so
// what the cache hands out cannot be the slice it keeps: one caller appending to
// its copy would otherwise write into the spare capacity every later caller
// reads, and give some agents a profile that matched a different host.
func TestTheCacheDoesNotHandOutItsOwnSlice(t *testing.T) {

	organisationId := uuid.New()

	// A non-nil handle that is never dialled: the seeded entry below short-circuits
	// listProfiles before it queries, and a nil one would take the no-database
	// path instead of the one under test.
	cache := newConfigCache(&sql.DB{})

	// Capacity above length is the case that bites: append writes in place rather
	// than reallocating, so the second caller sees the first caller's element.
	stored := make([]types.Profile, 1, 4)
	stored[0] = types.Profile{Name: "web"}
	cache.profiles[organisationId] = stored

	first, err := cache.listProfiles(organisationId)
	if err != nil {
		t.Fatal(err)
	}
	first = append(first, types.Profile{Name: "injected"})
	first[0].Name = "rewritten"

	second, err := cache.listProfiles(organisationId)
	if err != nil {
		t.Fatal(err)
	}
	if len(second) != 1 {
		t.Errorf("an append by one caller reached another: %d profiles", len(second))
	}
	if second[0].Name != "web" {
		t.Errorf("a write through one caller's copy reached another: %q", second[0].Name)
	}
}

// The gate. An ssh converge needs a key, a known_hosts file and an applier
// binary to push; without them the sweep must sit out entirely rather than fill
// the log with failures no operator can act on from the sweep's side. These are
// the same conditions matchingSSHHosts checks before including hosts in an
// operator's run, which is what keeps the two from disagreeing about whether
// agentless converge is available.
func TestSSHDriftSweepIsGatedOnBeingAbleToConverge(t *testing.T) {

	cp := &Controlplane{}
	if cp.sshConvergeReady() {
		t.Error("an unconfigured controlplane reported that it can converge over ssh")
	}

	// A database and ssh config but no applier binary: converge is the one ssh
	// function that needs the binary, so this must still be closed.
	cp = &Controlplane{authDB: &sql.DB{}, sshConfig: sshexec.Config{
		PrivateKeyPath: "/etc/konfig/ssh_key", KnownHostsPath: "/etc/konfig/known_hosts",
	}}
	if cp.sshConvergeReady() {
		t.Error("a controlplane with no applier binary reported that it can converge over ssh")
	}

	cp.applierBinaryPath = "/opt/konfig/konfig-agent"
	if !cp.sshConvergeReady() {
		t.Error("a fully configured controlplane reported that it cannot converge over ssh")
	}

	// And memory mode, where there are no organisations to scope an inventory to.
	cp.authDB = nil
	if cp.sshConvergeReady() {
		t.Error("memory mode reported that it can converge over ssh")
	}
}

// An unready controlplane must return rather than query, so the sweep is free on
// every deployment that does not use agentless at all - which is most of them.
func TestSSHSweepsReturnWithoutADatabaseCall(t *testing.T) {

	// A nil authDB would panic on a query; reaching one is the failure.
	cp := &Controlplane{driftInterval: time.Minute}
	cp.sshDriftSweep()
	cp.convergeOrganisationSSH(uuid.New())
}

// An inventory host takes the same deterministic splay an agent does, keyed on
// the same string its task is recorded under. Sharing the key matters: it is what
// makes a host's converge cadence as predictable as an agent's, and it is what
// stops a host and an agent of the same name colliding into one slot.
func TestSSHHostsSplayLikeAgents(t *testing.T) {

	interval := 5 * time.Minute

	first := driftSplay("ssh:web-01", interval)
	if first != driftSplay("ssh:web-01", interval) {
		t.Error("an ssh host's slot moved between sweeps")
	}
	if first >= interval {
		t.Errorf("slot %v is outside the interval %v", first, interval)
	}
	// The prefix is load-bearing: an agent named web-01 and an inventory host
	// named web-01 are different hosts and must not share a slot.
	if first == driftSplay("web-01", interval) {
		t.Error("an ssh host and a same-named agent landed in the same slot")
	}
}
