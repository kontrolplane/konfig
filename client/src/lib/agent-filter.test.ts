import { describe, expect, it } from 'vitest'
import { factLabel, fromSearchParams, matches, parseFact, toSearchParams } from './agent-filter'
import type { Agent } from './api/types'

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

// The three forms are deliberately the ones `konfig run --fact` takes: an
// operator should not have to learn the console's dialect of a language the CLI
// already speaks.
describe('parseFact', () => {
  it('reads the three forms', () => {
    expect(parseFact('role=web')).toEqual({ key: 'role', operator: 'equals', value: 'web' })
    expect(parseFact('env!=prod')).toEqual({ key: 'env', operator: 'not_equals', value: 'prod' })
    expect(parseFact('datacenter')).toEqual({ key: 'datacenter', operator: 'exists', value: '' })
  })

  it('reads != before =, or role!=web becomes the fact "role!"', () => {
    expect(parseFact('role!=web')?.key).toBe('role')
    expect(parseFact('role!=web')?.operator).toBe('not_equals')
  })

  it('refuses what it cannot read rather than widening the view', () => {
    // A half-typed chip must not become an existence test that matches most of
    // the fleet.
    expect(parseFact('')).toBeUndefined()
    expect(parseFact('=web')).toBeUndefined()
    expect(parseFact('role web')).toBeUndefined()
  })
})

describe('matches', () => {
  const web = agent('web-01', { role: 'web', env: 'prod' })
  const db = agent('db-01', { role: 'db' })

  it('filters on facts, which is the axis selectors target', () => {
    const filter = { query: '', status: 'all' as const, facts: [parseFact('role=web')!] }
    expect(matches(web, filter)).toBe(true)
    expect(matches(db, filter)).toBe(false)
  })

  it('treats an absent fact the way pkg/targeting does', () => {
    // db-01 reports no env at all, so it is not in env=prod...
    expect(matches(db, { query: '', status: 'all', facts: [parseFact('env=prod')!] })).toBe(false)
    // ...and it *is* in env!=prod, which is the asymmetry that silently widens a
    // selector if you get it backwards.
    expect(matches(db, { query: '', status: 'all', facts: [parseFact('env!=prod')!] })).toBe(true)
    expect(matches(web, { query: '', status: 'all', facts: [parseFact('env!=prod')!] })).toBe(false)
  })

  it('ANDs every requirement, and combines with search and status', () => {
    const filter = {
      query: 'web',
      status: 'online' as const,
      facts: [parseFact('role=web')!, parseFact('env=prod')!],
    }
    expect(matches(web, filter)).toBe(true)
    expect(matches(agent('web-02', { role: 'web' }), filter)).toBe(false)
    expect(matches(agent('web-03', { role: 'web', env: 'prod' }, 'offline'), filter)).toBe(false)
  })
})

// The URL is the state, so a filtered view is a link: the dashboard's "12 of
// 1000 failed to converge" can point at those twelve rather than at a bare list.
describe('the url carries the filter', () => {
  it('round-trips every chip', () => {
    const filter = {
      query: 'web',
      status: 'online' as const,
      facts: [parseFact('role=web')!, parseFact('env!=prod')!, parseFact('datacenter')!],
    }

    const params = toSearchParams(filter)
    expect(params.q).toBe('web')
    expect(params.status).toBe('online')
    expect(params.fact).toEqual(['role=web', 'env!=prod', 'datacenter'])

    expect(fromSearchParams(params as never)).toEqual(filter)
  })

  it('leaves nothing in the url when nothing is filtered', () => {
    expect(toSearchParams({ query: '', status: 'all', facts: [] })).toEqual({})
  })

  it('survives a single fact, which a url gives as a string not an array', () => {
    expect(fromSearchParams({ fact: 'role=web' }).facts).toHaveLength(1)
  })

  it('drops an unreadable chip rather than failing the page', () => {
    const filter = fromSearchParams({ fact: ['role=web', '=nonsense'] })
    expect(filter.facts).toHaveLength(1)
    expect(filter.facts[0].key).toBe('role')
  })
})

describe('factLabel', () => {
  it('renders a chip as the syntax it was typed in', () => {
    expect(factLabel(parseFact('role=web')!)).toBe('role=web')
    expect(factLabel(parseFact('env!=prod')!)).toBe('env!=prod')
    expect(factLabel(parseFact('datacenter')!)).toBe('datacenter')
  })
})
