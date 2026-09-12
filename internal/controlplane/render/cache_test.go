package render

import (
	"database/sql"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/internal/testdb"
	"github.com/kontrolplane/konfig/pkg/queries"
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

	renderer.BeginSweep(t.Context())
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
//
// Still installed, though: a write mid-sweep invalidates what was read, it
// does not turn caching off for the rest of the sweep.
func TestConfigCacheIsInvalidatedByAWrite(t *testing.T) {

	renderer := New(&sql.DB{}, nil, nil)
	renderer.BeginSweep(t.Context())
	t.Cleanup(renderer.EndSweep)

	organisationId := uuid.New()
	cached := renderer.cache
	cached.profiles[organisationId] = preloaded([]types.Profile{{Name: "stale"}})

	renderer.Invalidate()

	if renderer.cache == cached {
		t.Fatal("the cache survived a config write")
	}
	if len(renderer.cache.profiles) != 0 {
		t.Errorf("the replacement cache is not empty: %+v", renderer.cache.profiles)
	}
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

	cache := newConfigCache(t.Context(), nil)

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
//
// A non-nil handle that is never dialled: the seeded entry below
// short-circuits listProfiles before it queries, and a nil one would take
// the no-database path instead of the one under test. Capacity above length
// is the case that bites: append writes in place rather than reallocating,
// so the second caller sees the first caller's element.
func TestTheCacheDoesNotHandOutItsOwnSlice(t *testing.T) {

	organisationId := uuid.New()

	cache := newConfigCache(t.Context(), &sql.DB{})

	stored := make([]types.Profile, 1, 4)
	stored[0] = types.Profile{Name: "web"}
	cache.profiles[organisationId] = preloaded(stored)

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

// preloaded builds a cache entry that is already resolved, so a test can seed
// the cache without a database behind it.
func preloaded[T any](value T) *entry[T] {
	seeded := &entry[T]{}
	seeded.load(func() (T, error) { return value, nil })
	return seeded
}

// Modules are read once per sweep, not once per include.
//
// This was the gap the cache had: profiles, values and the source sha were
// memoised, and the module every profile include resolves went straight to the
// database each time. A fleet of a thousand agents, each matching two profiles
// with two includes, issued four thousand GetModuleByName queries per sweep for
// what is a handful of rows - inside the sweep whose entire purpose is to read
// an organisation's configuration once.
//
// Proved by deleting the module out from under the sweep. The second resolve can
// only succeed if it never went back to the database.
func TestModulesAreReadOncePerSweep(t *testing.T) {

	db := testdb.Open(t)

	var organisationId uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('module-cache') RETURNING id`).Scan(&organisationId); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(`DELETE FROM organisations WHERE id = $1`, organisationId) })

	if _, err := queries.CreateModule(t.Context(), db, queries.CreateModuleParams{
		OrganisationId: organisationId,
		Name:           "monitoring",
		Document:       `package "node_exporter" { ensure = "present" }`,
	}); err != nil {
		t.Fatal(err)
	}

	renderer := New(db, nil, nil)
	renderer.BeginSweep(t.Context())
	t.Cleanup(renderer.EndSweep)

	first, err := renderer.ModuleByName(t.Context(), organisationId, "monitoring")
	if err != nil {
		t.Fatalf("resolving the module: %v", err)
	}
	if first.Name != "monitoring" {
		t.Fatalf("resolved %q, want monitoring", first.Name)
	}

	if _, err := db.Exec(`DELETE FROM modules WHERE organisation_id = $1`, organisationId); err != nil {
		t.Fatal(err)
	}

	second, err := renderer.ModuleByName(t.Context(), organisationId, "monitoring")
	if err != nil {
		t.Fatalf("the second resolve went back to the database: %v", err)
	}
	if second.Name != "monitoring" {
		t.Errorf("resolved %q on the second call, want monitoring", second.Name)
	}

	// And the sweep ending puts it back to reading the database, so a cache is
	// never what a converge outside a sweep is trusting.
	renderer.EndSweep()
	if _, err := renderer.ModuleByName(t.Context(), organisationId, "monitoring"); err == nil {
		t.Error("the module resolved after the sweep ended, so the cache outlived it")
	}
	renderer.BeginSweep(t.Context())
}

// A profile including a module that does not exist has to say so identically
// whether or not a sweep is running, because that error is what stops the
// include being rendered as an empty state.
func TestAMissingModuleFailsTheSameWayInsideASweep(t *testing.T) {

	db := testdb.Open(t)

	var organisationId uuid.UUID
	if err := db.QueryRow(`INSERT INTO organisations (name) VALUES ('module-missing') RETURNING id`).Scan(&organisationId); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Exec(`DELETE FROM organisations WHERE id = $1`, organisationId) })

	renderer := New(db, nil, nil)

	uncached, outside := renderer.ModuleByName(t.Context(), organisationId, "absent")
	if outside == nil {
		t.Fatal("a missing module resolved outside a sweep")
	}

	renderer.BeginSweep(t.Context())
	defer renderer.EndSweep()

	cached, inside := renderer.ModuleByName(t.Context(), organisationId, "absent")
	if inside == nil {
		t.Fatal("a missing module resolved inside a sweep")
	}

	if uncached.Name != cached.Name {
		t.Errorf("the two paths returned different modules: %+v and %+v", uncached, cached)
	}
	if outside.Error() != inside.Error() {
		t.Errorf("the sweep reports a missing module as %q, the database path as %q", inside, outside)
	}
}

// A read that fails is not remembered.
//
// This is the difference between a blip costing one agent and a blip
// unconfiguring an organisation. The consumer of a failed profile read treats it
// as "this organisation declares nothing" and renders a state with every
// profile-managed resource removed, and a sweep spans the whole drift interval -
// so a memoised error would do that to every agent in the org until the sweep
// ended.
func TestAFailedReadIsNotCached(t *testing.T) {

	slot := &entry[[]types.Profile]{}

	attempts := 0
	read := func() ([]types.Profile, error) {
		attempts++
		if attempts == 1 {
			return nil, errors.New("connection reset by peer")
		}
		return []types.Profile{{Name: "web"}}, nil
	}

	if _, err := slot.load(read); err == nil {
		t.Fatal("the first read was meant to fail")
	}

	profiles, err := slot.load(read)
	if err != nil {
		t.Fatalf("the failure was cached, so every later agent inherits it: %v", err)
	}
	if len(profiles) != 1 || profiles[0].Name != "web" {
		t.Errorf("the retry returned %+v, want the profiles the second read found", profiles)
	}
	if attempts != 2 {
		t.Errorf("read attempts = %d, want the failure retried exactly once", attempts)
	}
}

// A successful read is remembered, which is the whole point of the cache: a
// thousand agents in one organisation must not be a thousand queries.
func TestASuccessfulReadIsCached(t *testing.T) {

	slot := &entry[[]types.Profile]{}

	reads := 0
	read := func() ([]types.Profile, error) {
		reads++
		return []types.Profile{{Name: "web"}}, nil
	}

	for i := 0; i < 50; i++ {
		if _, err := slot.load(read); err != nil {
			t.Fatal(err)
		}
	}

	if reads != 1 {
		t.Errorf("the database was read %d times for fifty agents, want once", reads)
	}
}

// Concurrent callers still produce exactly one read, which is what keeps the
// sweep from stampeding the database when a wave of workers starts together.
func TestConcurrentCallersShareOneRead(t *testing.T) {

	slot := &entry[[]types.Profile]{}

	var mu sync.Mutex
	reads := 0
	read := func() ([]types.Profile, error) {
		mu.Lock()
		reads++
		mu.Unlock()
		time.Sleep(5 * time.Millisecond)
		return []types.Profile{{Name: "web"}}, nil
	}

	var workers sync.WaitGroup
	for i := 0; i < 20; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			slot.load(read)
		}()
	}
	workers.Wait()

	mu.Lock()
	defer mu.Unlock()
	if reads != 1 {
		t.Errorf("twenty concurrent callers caused %d reads, want one", reads)
	}
}
