import { describe, expect, it } from 'vitest'
import {
  BEHIND_CONFIG,
  compareAgents,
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

  it('searches name and id', () => {
    expect(matches(web, { query: 'web-01', status: 'all' })).toBe(true)
    expect(matches(db, { query: 'web', status: 'all' })).toBe(false)
  })

  // The haystack is what the row displays. An operator pasting the address out
  // of an alert - the one string they reliably have in hand during an incident -
  // used to get "no agents match your filters" about a host whose card was
  // showing that exact address beside its name.
  it('searches the hostname and ip the card renders, and no other fact', () => {
    const host = agent('a-7f3c', { hostname: 'web-01.eu.internal', ip: '10.0.4.21', role: 'web' })

    expect(matches(host, { query: '10.0.4.21', status: 'all' })).toBe(true)
    expect(matches(host, { query: 'eu.internal', status: 'all' })).toBe(true)
    // `role` is not on the card, so it is not searchable: a search that matched
    // invisible fields would return rows with no visible reason to be there.
    expect(matches(host, { query: 'web', status: 'all' })).toBe(true)
    expect(matches(agent('a-1', { role: 'database' }), { query: 'database', status: 'all' })).toBe(
      false,
    )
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

// The fleet list renders in this order, and the server promises none of its own:
// `SELECT … FROM agents` has no ORDER BY, so without this the rows could change
// places between two of the list's ten-second polls. Which makes the ordering
// itself the contract - and the hosts that need attention leading it the point.
describe('the fleet order', () => {
  const online = agent('web-02', {}, 'online')
  const offline = agent('db-01', {}, 'offline')
  const unreachable = agent('cache-01', {}, 'unreachable')

  const sorted = (fleet: Agent[], notApplied: (a: Agent) => number = () => 0) =>
    [...fleet].sort((a, b) => compareAgents(a, b, notApplied)).map((a) => a.name)

  it('puts a host that stopped answering above one that said goodbye', () => {
    expect(sorted([online, offline, unreachable])).toEqual(['cache-01', 'db-01', 'web-02'])
  })

  it('ranks a host with unapplied resources above a clean one', () => {
    const drifting = agent('web-01', {}, 'online')
    expect(sorted([online, drifting], (a) => (a.name === 'web-01' ? 3 : 0))).toEqual([
      'web-01',
      'web-02',
    ])
  })

  it('sorts by name within a rank, so the order is stable across polls', () => {
    const a = agent('app-02', {}, 'online')
    const b = agent('app-01', {}, 'online')
    expect(sorted([a, b])).toEqual(['app-01', 'app-02'])
    expect(sorted([b, a])).toEqual(['app-01', 'app-02'])
  })
})
