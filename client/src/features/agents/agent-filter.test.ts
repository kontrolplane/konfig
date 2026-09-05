import { describe, expect, it } from 'vitest'
import { fromSearchParams, matches, toSearchParams } from './agent-filter'
import type { Agent } from '@/lib/api/types'

const agent = (
  id: string,
  facts: Record<string, string>,
  status: Agent['status'] = 'online',
): Agent => ({
  id,
  name: id,
  status,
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

describe('the url carries the filter', () => {
  it('round-trips', () => {
    const filter = { query: 'web', status: 'online' as const }
    expect(toSearchParams(filter)).toEqual({ q: 'web', status: 'online' })
    expect(fromSearchParams(toSearchParams(filter))).toEqual(filter)
  })

  it('leaves nothing in the url when nothing is filtered', () => {
    expect(toSearchParams({ query: '', status: 'all' })).toEqual({})
  })

  // A hand-edited or stale link must not leave the page in a state the Select
  // cannot render, so anything that is not a status falls back to all.
  it('falls back to all statuses on an unreadable one', () => {
    expect(fromSearchParams({ status: 'nonsense' }).status).toBe('all')
    expect(fromSearchParams({}).status).toBe('all')
  })
})
