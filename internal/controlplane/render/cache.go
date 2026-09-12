package render

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// BeginSweep turns the sweep cache on; EndSweep turns it off.
//
// Reference counted, because there is no longer one sweep. The cache was
// installed by the drift check alone, which meant every other fleet-wide
// path - a converge after a git sync, a profile converge, an operator's `run
// converge` - re-read and re-parsed an organisation's whole configuration once
// per agent. Wrapping those in a sweep too means two can legitimately overlap: a
// merged pull request converging the fleet while the drift interval comes
// round. Counting keeps the inner one from tearing the cache out from under the
// outer one halfway through.
//
// The context is the sweep's, not whoever happens to miss the cache first. A
// cached read is loaded once and handed to every agent being rendered, so tying
// it to one caller would let a single abandoned request cancel the read the
// whole sweep is waiting on - and the entry keeps that error for the rest of the
// sweep, which is a fleet rendering nothing.
func (r *Renderer) BeginSweep(ctx context.Context) {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()

	r.sweeps++
	if r.cache == nil {
		r.cache = newConfigCache(ctx, r.db)
	}
}

func (r *Renderer) EndSweep() {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()

	if r.sweeps > 0 {
		r.sweeps--
	}
	if r.sweeps == 0 {
		r.cache = nil
	}
}

// Invalidate drops whatever the current sweep has cached. Called
// whenever an organisation's configuration changes, so a converge that follows a
// git sync reads the configuration the sync just wrote rather than the one the
// sweep read minutes earlier. Cheap and blunt on purpose: config changes rarely,
// sweeps are frequent, and a wrong converge costs far more than a re-query.
func (r *Renderer) Invalidate() {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()
	if r.cache != nil {
		r.cache = newConfigCache(r.cache.ctx, r.db)
	}
}

// Profiles returns an organisation's profiles through the sweep cache when one
// is installed, and straight from the database otherwise.
func (r *Renderer) Profiles(ctx context.Context, organisationId uuid.UUID) ([]types.Profile, error) {

	r.cacheMu.RLock()
	cache := r.cache
	r.cacheMu.RUnlock()

	if cache != nil {
		return cache.listProfiles(organisationId)
	}
	return queries.ListProfiles(ctx, r.db, organisationId)
}

// ConfigValues is Profiles for values.
func (r *Renderer) ConfigValues(ctx context.Context, organisationId uuid.UUID) ([]types.Value, error) {

	r.cacheMu.RLock()
	cache := r.cache
	r.cacheMu.RUnlock()

	if cache != nil {
		return cache.listValues(organisationId)
	}
	return queries.ListValues(ctx, r.db, organisationId)
}

// ModuleByName is Profiles for a single module, resolving a profile's include.
func (r *Renderer) ModuleByName(ctx context.Context, organisationId uuid.UUID, name string) (types.Module, error) {

	r.cacheMu.RLock()
	cache := r.cache
	r.cacheMu.RUnlock()

	if cache != nil {
		return cache.moduleByName(organisationId, name)
	}
	return queries.GetModuleByName(ctx, r.db, organisationId, name)
}

// SourceSha returns the commit an organisation's configuration was last
// reconciled from, through the sweep cache when one is installed.
//
// Read here rather than at the dispatch because this is where an organisation's
// configuration is already being read once per sweep: asking per agent would be
// a thousand identical queries for one answer, which is the cost this cache was
// built to remove.
//
// An organisation with no git source, or one that has never synced, has no
// commit and reports the empty string - which reads as "not known" downstream
// and never as a mismatch.
func (r *Renderer) SourceSha(ctx context.Context, organisationId uuid.UUID) string {

	r.cacheMu.RLock()
	cache := r.cache
	r.cacheMu.RUnlock()

	if cache != nil {
		return cache.sourceSha(organisationId)
	}
	return sourceShaFrom(ctx, r.db, organisationId)
}

// sourceShaFrom reads the sha straight from the database. An error is the empty
// string on purpose: a sha nobody could read is a sha this converge cannot
// claim, and the alternative - failing the dispatch - would stop a fleet
// converging over a bookkeeping column.
func sourceShaFrom(ctx context.Context, db *sql.DB, organisationId uuid.UUID) string {

	if db == nil || organisationId == uuid.Nil {
		return ""
	}
	source, err := queries.GetGitSource(ctx, db, organisationId)
	if err != nil {
		return ""
	}
	return source.LastSha
}

// errNoConfigDatabase is returned when a cache is installed without a database
// to fill it from. It exists so the render path can tell "this organisation
// declares nothing" from "konfig could not find out", which are the same empty
// slice and very different desired states.
var errNoConfigDatabase = errors.New("no configuration database")

// handout returns a caller's copy of a cached slice.
//
// Every reader gets the same underlying config for the length of a sweep, so an
// `append` that fits in spare capacity, or a write through an element, would
// reach every other agent being rendered concurrently. The copy is shallow and
// deliberately so: it costs one small allocation per agent against an HCL parse,
// and it stops the accidents that are easy to write (append, element
// reassignment). It does **not** deep-copy a profile's maps or slices, so the
// contract for a caller stays "treat what the cache hands you as read-only" -
// this narrows the blast radius rather than removing the rule.
func handout[T any](cached []T) []T {
	if cached == nil {
		return nil
	}
	copied := make([]T, len(cached))
	copy(copied, cached)
	return copied
}

// entry is one cached read, shared by however many agents ask for it.
//
// Its own lock is what keeps the database read off the cache's mutex. Holding a
// single lock across a query meant every worker in the sweep - twenty of them -
// queued behind whoever missed first, so a slow database stalled the sweep on a
// lock rather than on the query, and twenty goroutines waited for a read that
// only one of them needed. The map lock is now held just long enough to hand
// back the entry, and the waiting happens here: still one read per organisation,
// but only the callers who want *that* organisation wait for it.
//
// A failure is never cached, and that is the important half.
//
// sync.Once would have been the obvious way to write this, and it is wrong here:
// Once memoises the error too. The consumer of a failed read treats it as "this
// organisation declares nothing" - MatchedProfileStates logs and returns nil -
// so an empty profile set becomes a desired state with every profile-managed
// resource removed, and removal is a real converge operation. Cached, one
// connection reset or one statement timeout on one agent's read would do that to
// every agent in the organisation for the rest of the sweep, and a sweep spans
// the whole drift interval by design. Before this cache existed the same blip
// cost exactly one agent, and the next one re-read successfully.
//
// So a failed read leaves the entry unresolved and the next caller tries again,
// while a successful one is shared by everybody who asked. The cost of getting
// that wrong is a fleet unconfiguring itself; the cost of retrying is a second
// query.
type entry[T any] struct {
	mu       sync.Mutex
	resolved bool
	value    T
}

func (e *entry[T]) load(read func() (T, error)) (T, error) {

	e.mu.Lock()
	defer e.mu.Unlock()

	if e.resolved {
		return e.value, nil
	}

	value, err := read()
	if err != nil {
		var zero T
		return zero, err
	}

	e.value = value
	e.resolved = true
	return e.value, nil
}

// configCache holds one sweep's organisation config, so a fleet of a thousand
// agents in one organisation reads its profiles once rather than a thousand
// times.
type configCache struct {
	db *sql.DB
	// ctx is the sweep's, because every read loaded here is shared: it must not
	// be cancellable by whichever reader happened to trigger it.
	ctx context.Context

	mu       sync.Mutex
	profiles map[uuid.UUID]*entry[[]types.Profile]
	values   map[uuid.UUID]*entry[[]types.Value]
	modules  map[uuid.UUID]*entry[map[string]types.Module]
	shas     map[uuid.UUID]*entry[string]
}

func newConfigCache(ctx context.Context, db *sql.DB) *configCache {
	return &configCache{
		db:       db,
		ctx:      ctx,
		profiles: map[uuid.UUID]*entry[[]types.Profile]{},
		values:   map[uuid.UUID]*entry[[]types.Value]{},
		modules:  map[uuid.UUID]*entry[map[string]types.Module]{},
		shas:     map[uuid.UUID]*entry[string]{},
	}
}

// slot returns the entry for an organisation, creating it if this is the first
// ask. The map lock covers only this.
func slot[T any](mu *sync.Mutex, into map[uuid.UUID]*entry[T], organisationId uuid.UUID) *entry[T] {
	mu.Lock()
	defer mu.Unlock()

	found, ok := into[organisationId]
	if !ok {
		found = &entry[T]{}
		into[organisationId] = found
	}
	return found
}

// listProfiles returns the organisation's profiles, reading them once per sweep.
// A read error is returned rather than an empty set: the caller asked a question
// this cache cannot answer, and empty would render an empty desired state for
// every agent in the sweep - a silent unconfigure rather than a visible
// failure.
func (c *configCache) listProfiles(organisationId uuid.UUID) ([]types.Profile, error) {

	if c == nil || c.db == nil {
		return nil, errNoConfigDatabase
	}

	profiles, err := slot(&c.mu, c.profiles, organisationId).load(func() ([]types.Profile, error) {
		return queries.ListProfiles(c.ctx, c.db, organisationId)
	})
	if err != nil {
		return nil, err
	}
	return handout(profiles), nil
}

// listValues returns the organisation's values, reading them once per sweep.
func (c *configCache) listValues(organisationId uuid.UUID) ([]types.Value, error) {

	if c == nil || c.db == nil {
		return nil, errNoConfigDatabase
	}

	values, err := slot(&c.mu, c.values, organisationId).load(func() ([]types.Value, error) {
		return queries.ListValues(c.ctx, c.db, organisationId)
	})
	if err != nil {
		return nil, err
	}
	return handout(values), nil
}

// moduleByName resolves one of the organisation's modules, having read all of
// them once per sweep.
//
// This is the read the cache was missing. A profile's includes are resolved per
// include, per profile, per agent, and each one used to be its own
// GetModuleByName - so the sweep this cache exists to flatten still issued
// thousands of queries for what is a handful of rows. Reading the whole set once
// and indexing it costs one query per organisation and answers every include
// from memory.
func (c *configCache) moduleByName(organisationId uuid.UUID, name string) (types.Module, error) {

	if c == nil || c.db == nil {
		return types.Module{}, errNoConfigDatabase
	}

	byName, err := slot(&c.mu, c.modules, organisationId).load(func() (map[string]types.Module, error) {
		modules, err := queries.ListModules(c.ctx, c.db, organisationId)
		if err != nil {
			return nil, err
		}
		indexed := make(map[string]types.Module, len(modules))
		for _, module := range modules {
			indexed[module.Name] = module
		}
		return indexed, nil
	})
	if err != nil {
		return types.Module{}, err
	}

	module, found := byName[name]
	if !found {
		// Worded exactly as GetModuleByName words it, so a profile including a
		// module that does not exist reports the same thing whether or not a
		// sweep is running - that error reaches an operator's log, and it must
		// not change depending on what else the controlplane happened to be
		// doing at the time.
		return types.Module{}, fmt.Errorf("module %q not found", name)
	}
	return module, nil
}

// sourceSha returns the organisation's last reconciled commit, reading it once
// per sweep. Unlike the config reads either side of it, a miss is cached: the
// empty string is a legitimate answer (no source, or never synced) and re-asking
// for every agent in the fleet would defeat the point.
func (c *configCache) sourceSha(organisationId uuid.UUID) string {

	if c == nil {
		return ""
	}

	sha, _ := slot(&c.mu, c.shas, organisationId).load(func() (string, error) {
		return sourceShaFrom(c.ctx, c.db, organisationId), nil
	})
	return sha
}
