import { describe, expect, it } from 'vitest'
import {
  BEHIND_CONFIG,
  fromSearchParams,
  isBehind,
  matches,
  NOT_REPORTING,
  toSearchParams,
} from './agent-filter'
import type { Agent } from '@/lib/api/types'

const agent = (
  id: string,
  facts: Record<string, string>,
  status: Agent['status'] = 'online',
): Agent => ({
  id,
  name: id,
  status,
  organisation_id: '00000000-0000-0000-0000-000000000000',
  last_seen: '2026-08-15T10:00:00Z',
  facts,
})

describe('matches', () => {
  const web = agent('web-01', { role: 'web', env: 'prod' })
  const db = agent('db-01', { role: 'database' }, 'offline')

  it('searches name and id, not facts', () => {
    expect(matches(web, { query: 'web-01', status: 'all' })).toBe(true)
    expect(matches(db, { query: 'web', status: 'all' })).toBe(false)
  })

  it('is case-insensitive, since a hostname is typed however it is remembered', () => {
    expect(matches(web, { query: 'WEB', status: 'all' })).toBe(true)
  })

  it('combines search with status', () => {
    expect(matches(db, { query: 'db', status: 'offline' })).toBe(true)
    expect(matches(db, { query: 'db', status: 'online' })).toBe(false)
  })
})

// A hand-edited or stale link must not leave the page in a state the Select
// cannot render, so anything that is not a status falls back to all.
describe('the url carries the filter', () => {
  it('round-trips', () => {
    const filter = { query: 'web', status: 'online' as const }
    expect(toSearchParams(filter)).toEqual({ q: 'web', status: 'online' })
    expect(fromSearchParams(toSearchParams(filter))).toEqual(filter)
  })

  it('leaves nothing in the url when nothing is filtered', () => {
    expect(toSearchParams({ query: '', status: 'all' })).toEqual({})
  })

  it('falls back to all statuses on an unreadable one', () => {
    expect(fromSearchParams({ status: 'nonsense' }).status).toBe('all')
    expect(fromSearchParams({}).status).toBe('all')
  })

  it('carries the compound filter, which the dashboard links into', () => {
    const filter = { query: '', status: NOT_REPORTING }
    expect(toSearchParams(filter)).toEqual({ status: NOT_REPORTING })
    expect(fromSearchParams(toSearchParams(filter))).toEqual(filter)
  })
})

// The dashboard's "not reporting" tile counts offline and unreachable together
// and links here with this filter. If the two ever disagree the tile becomes a
// lie - it says three and the list it opens shows a different set - so the set
// this filter selects is pinned down rather than left to the view.
describe('not reporting', () => {
  const online = agent('web-01', {}, 'online')
  const offline = agent('db-01', {}, 'offline')
  const unreachable = agent('cache-01', {}, 'unreachable')

  it('is every agent that is not online', () => {
    expect(matches(offline, { query: '', status: NOT_REPORTING })).toBe(true)
    expect(matches(unreachable, { query: '', status: NOT_REPORTING })).toBe(true)
    expect(matches(online, { query: '', status: NOT_REPORTING })).toBe(false)
  })

  it('still narrows by search', () => {
    expect(matches(offline, { query: 'db', status: NOT_REPORTING })).toBe(true)
    expect(matches(unreachable, { query: 'db', status: NOT_REPORTING })).toBe(false)
  })

  it('leaves the single statuses alone', () => {
    expect(matches(unreachable, { query: '', status: 'offline' })).toBe(false)
    expect(matches(offline, { query: '', status: 'offline' })).toBe(true)
  })
})

// The dashboard's fourth headline tile counts drift and links here with this
// filter, so the two have to select the same set for the same reason the
// "not reporting" pair does.
//
// The rule that matters is what happens to a host that has reported no commit:
// it is neither behind nor current, and counting it as either is the failure
// mode. Reading silence as "current" tells an operator their change landed
// everywhere when it may have landed nowhere.
describe('behind config', () => {
  const SOURCE = 'a701ba3'
  const current = { ...agent('web-01', {}), converged_sha: SOURCE }
  const stale = { ...agent('db-01', {}), converged_sha: '0000000' }
  const silent = agent('legacy-01', {})

  const filter = { query: '', status: BEHIND_CONFIG }

  it('selects hosts converged at another commit', () => {
    expect(matches(stale, filter, SOURCE)).toBe(true)
    expect(matches(current, filter, SOURCE)).toBe(false)
  })

  it('never counts a host that has reported no commit', () => {
    expect(matches(silent, filter, SOURCE)).toBe(false)
    expect(isBehind(silent, SOURCE)).toBe(false)
  })

  it('selects nothing when there is no commit to compare against', () => {
    expect(matches(stale, filter, undefined)).toBe(false)
    expect(matches(stale, filter, '')).toBe(false)
  })

  it('still narrows by search', () => {
    expect(matches(stale, { query: 'db', status: BEHIND_CONFIG }, SOURCE)).toBe(true)
    expect(matches(stale, { query: 'web', status: BEHIND_CONFIG }, SOURCE)).toBe(false)
  })
})
