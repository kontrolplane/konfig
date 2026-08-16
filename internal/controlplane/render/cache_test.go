package render

import (
	"database/sql"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The sweep cache is what stops 1000 agents in one organisation from making 1000
// identical profile queries. It must be off outside a sweep, so a converge
// triggered by a git sync or a reactor always reads live configuration.
func TestConfigCacheIsOffOutsideASweep(t *testing.T) {

	renderer := New(&sql.DB{}, nil, nil)

	if renderer.cache != nil {
		t.Error("a cache is installed before any sweep has started")
	}

	renderer.BeginSweep()
	if renderer.cache == nil {
		t.Error("the sweep did not install a cache")
	}

	renderer.EndSweep()
	if renderer.cache != nil {
		t.Error("the cache outlived the sweep")
	}
}

// And a config write during a sweep drops it, so a converge that follows a git
// sync reads what the sync wrote rather than what the sweep read minutes before.
func TestConfigCacheIsInvalidatedByAWrite(t *testing.T) {

	renderer := New(&sql.DB{}, nil, nil)
	renderer.BeginSweep()
	t.Cleanup(renderer.EndSweep)

	organisationId := uuid.New()
	cached := renderer.cache
	cached.profiles[organisationId] = []types.Profile{{Name: "stale"}}

	renderer.Invalidate()

	if renderer.cache == cached {
		t.Fatal("the cache survived a config write")
	}
	if len(renderer.cache.profiles) != 0 {
		t.Errorf("the replacement cache is not empty: %+v", renderer.cache.profiles)
	}
	// Still installed, though: a write mid-sweep invalidates what was read, it
	// does not turn caching off for the rest of the sweep.
	if renderer.cache == nil {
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
