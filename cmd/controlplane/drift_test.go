package main

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/storage"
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

	cp := NewControlplane(storage.NewMemory(), nil)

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

	cp := NewControlplane(storage.NewMemory(), nil)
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
