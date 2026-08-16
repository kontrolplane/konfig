package render

import (
	"database/sql"
	"errors"
	"sync"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/queries"
	"github.com/kontrolplane/konfig/pkg/types"
)

// BeginSweep turns the sweep cache on; EndSweep turns it off.
func (r *Renderer) BeginSweep() {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()
	r.cache = newConfigCache(r.db)
}
func (r *Renderer) EndSweep() {
	r.cacheMu.Lock()
	defer r.cacheMu.Unlock()
	r.cache = nil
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
		r.cache = newConfigCache(r.db)
	}
}

// Profiles returns an organisation's profiles through the sweep cache when one
// is installed, and straight from the database otherwise.
func (r *Renderer) Profiles(organisationId uuid.UUID) ([]types.Profile, error) {

	r.cacheMu.RLock()
	cache := r.cache
	r.cacheMu.RUnlock()

	if cache != nil {
		return cache.listProfiles(organisationId)
	}
	return queries.ListProfiles(r.db, organisationId)
}

// ConfigValues is Profiles for values.
func (r *Renderer) ConfigValues(organisationId uuid.UUID) ([]types.Value, error) {

	r.cacheMu.RLock()
	cache := r.cache
	r.cacheMu.RUnlock()

	if cache != nil {
		return cache.listValues(organisationId)
	}
	return queries.ListValues(r.db, organisationId)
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

// configCache holds one sweep's organisation config, so a fleet of a thousand
// agents in one organisation reads its profiles once rather than a thousand
// times.
type configCache struct {
	db *sql.DB

	mu       sync.Mutex
	profiles map[uuid.UUID][]types.Profile
	values   map[uuid.UUID][]types.Value
}

func newConfigCache(db *sql.DB) *configCache {
	return &configCache{
		db:       db,
		profiles: map[uuid.UUID][]types.Profile{},
		values:   map[uuid.UUID][]types.Value{},
	}
}

// listProfiles returns the organisation's profiles, reading them once per sweep.
func (c *configCache) listProfiles(organisationId uuid.UUID) ([]types.Profile, error) {

	if c == nil || c.db == nil {
		// Not "no profiles": the caller asked a question this cache cannot answer,
		// and returning an empty set would render an empty desired state for every
		// agent in the sweep - a silent unconfigure rather than a visible failure.
		return nil, errNoConfigDatabase
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if cached, ok := c.profiles[organisationId]; ok {
		return handout(cached), nil
	}

	profiles, err := queries.ListProfiles(c.db, organisationId)
	if err != nil {
		return nil, err
	}
	c.profiles[organisationId] = profiles
	return handout(profiles), nil
}

// listValues returns the organisation's values, reading them once per sweep.
func (c *configCache) listValues(organisationId uuid.UUID) ([]types.Value, error) {

	if c == nil || c.db == nil {
		return nil, errNoConfigDatabase
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if cached, ok := c.values[organisationId]; ok {
		return handout(cached), nil
	}

	values, err := queries.ListValues(c.db, organisationId)
	if err != nil {
		return nil, err
	}
	c.values[organisationId] = values
	return handout(values), nil
}
