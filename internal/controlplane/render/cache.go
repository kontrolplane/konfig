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
func (r *Renderer) SourceSha(organisationId uuid.UUID) string {

	r.cacheMu.RLock()
	cache := r.cache
	r.cacheMu.RUnlock()

	if cache != nil {
		return cache.sourceSha(organisationId)
	}
	return sourceShaFrom(r.db, organisationId)
}

// sourceShaFrom reads the sha straight from the database. An error is the empty
// string on purpose: a sha nobody could read is a sha this converge cannot
// claim, and the alternative - failing the dispatch - would stop a fleet
// converging over a bookkeeping column.
func sourceShaFrom(db *sql.DB, organisationId uuid.UUID) string {

	if db == nil || organisationId == uuid.Nil {
		return ""
	}
	source, err := queries.GetGitSource(db, organisationId)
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

// configCache holds one sweep's organisation config, so a fleet of a thousand
// agents in one organisation reads its profiles once rather than a thousand
// times.
type configCache struct {
	db *sql.DB

	mu       sync.Mutex
	profiles map[uuid.UUID][]types.Profile
	values   map[uuid.UUID][]types.Value
	shas     map[uuid.UUID]string
}

func newConfigCache(db *sql.DB) *configCache {
	return &configCache{
		db:       db,
		profiles: map[uuid.UUID][]types.Profile{},
		values:   map[uuid.UUID][]types.Value{},
		shas:     map[uuid.UUID]string{},
	}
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

// sourceSha returns the organisation's last reconciled commit, reading it once
// per sweep. Unlike the config reads either side of it, a miss is cached: the
// empty string is a legitimate answer (no source, or never synced) and re-asking
// for every agent in the fleet would defeat the point.
func (c *configCache) sourceSha(organisationId uuid.UUID) string {

	if c == nil {
		return ""
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if cached, ok := c.shas[organisationId]; ok {
		return cached
	}

	sha := sourceShaFrom(c.db, organisationId)
	c.shas[organisationId] = sha
	return sha
}
