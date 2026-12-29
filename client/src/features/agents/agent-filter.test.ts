import { describe, expect, it } from 'vitest'
import {
  BEHIND_CONFIG,
  compileFilter,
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

// The free-text half of the filter, exhaustively, because it is the part of the
// console that decides which machines an operator is looking at. Everything
// else on this page describes the fleet; this narrows it, and a filter that
// selects one machine more than the operator described is how the wrong box
// gets a command. A filter that selects one too few is visible - they go
// looking for the host they expected; a phantom match is not.
//
// Worth stating what the grammar is, because the console has a second and much
// richer one: `lib/selector.ts` mirrors pkg/targeting and matches *facts*, with
// exists / equals / not_equals / in / glob. This is not that. This is a plain
// case-insensitive substring over two fields, name and id, and the tests below
// pin it as such - a query that looks like selector syntax (`role=web`) is
// matched as the literal characters, never parsed. Making this page's box a
// second, subtly different fact grammar would be the worst of both: an operator
// who learned one would read the other wrong.
describe('the search box, character by character', () => {
  const web = agent('web-01', { role: 'web' })
  const withId = { ...agent('web-01', {}), id: 'a7f3c2d1' }

  it('matches every agent when nothing is typed', () => {
    expect(matches(web, { query: '', status: 'all' })).toBe(true)
    // ...including one that has reported no facts at all, which is a host the
    // fact-based selector grammar would exclude.
    expect(matches(agent('bare-01', {}), { query: '', status: 'all' })).toBe(true)
  })

  it('matches nothing that does not contain the query', () => {
    expect(matches(web, { query: 'postgres', status: 'all' })).toBe(false)
  })

  // The regression. The haystack used to be `${name} ${id}` as one string, so
  // the space it joined on was matchable and a query straddling the join
  // selected a host that contains it in neither field.
  it('never matches across the name/id boundary', () => {
    expect(withId.name).toBe('web-01')
    expect(withId.id).toBe('a7f3c2d1')

    expect(matches(withId, { query: '01 a7', status: 'all' })).toBe(false)
    // Both halves on their own still match, so the fix narrowed exactly the
    // phantom and nothing else.
    expect(matches(withId, { query: '01', status: 'all' })).toBe(true)
    expect(matches(withId, { query: 'a7', status: 'all' })).toBe(true)
  })

  it('matches the id as well as the name', () => {
    expect(matches(withId, { query: 'a7f3', status: 'all' })).toBe(true)
  })

  // Case folds on both sides: the operator's typing and the value the
  // controlplane reported. A hostname is typed however it is remembered.
  it('folds case in both directions', () => {
    const shouty = agent('WEB-PROD-01', {})

    expect(matches(shouty, { query: 'web', status: 'all' })).toBe(true)
    expect(matches(agent('web-prod-01', {}), { query: 'WEB', status: 'all' })).toBe(true)
  })

  // Substring, not exact, and that is the deliberate choice: an operator types
  // the part of a hostname they remember. The consequence is worth pinning -
  // `web-01` is also selected by `web`, so a fleet of web-01..web-40 answers a
  // one-word query with forty hosts, which is the behaviour and not a bug.
  it('is a substring match and not an exact one', () => {
    expect(matches(web, { query: 'web', status: 'all' })).toBe(true)
    expect(matches(web, { query: 'web-01', status: 'all' })).toBe(true)
    expect(matches(agent('web-02', {}), { query: 'web', status: 'all' })).toBe(true)
    expect(matches(agent('web-02', {}), { query: 'web-01', status: 'all' })).toBe(false)
  })

  // Surrounding whitespace is the operator's, not the data's - a hostname
  // pasted out of a terminal brings a trailing space with it.
  it('ignores whitespace around the query', () => {
    expect(matches(web, { query: '  web-01  ', status: 'all' })).toBe(true)
    expect(matches(web, { query: '   ', status: 'all' })).toBe(true)
  })

  // Interior whitespace is not stripped, because a query of "web 01" is a
  // description of nothing this filter can match and saying so is honest.
  // Collapsing it would be the console guessing which two fields the operator
  // meant to span - the guess the name/id boundary bug made by accident.
  it('treats whitespace inside the query as literal', () => {
    expect(matches(web, { query: 'web 01', status: 'all' })).toBe(false)
  })

  // Nothing in the query is punctuation to this filter. A `=` is not an
  // operator, a `,` is not a separator, and neither is silently dropped - the
  // alternative, parsing them, would mean `role=web` quietly selected every
  // host rather than none, which is the direction that gets a command sent
  // somewhere it was not meant to go.
  it.each([
    ['an equals sign', 'role=web'],
    ['a comma', 'web,db'],
    ['both', 'role=web,env=prod'],
    ['a glob', 'web-*'],
  ])('matches %s literally rather than parsing it', (_label, query) => {
    expect(matches(web, { query, status: 'all' })).toBe(false)
    expect(matches(agent(query, {}), { query, status: 'all' })).toBe(true)
  })

  // A literal query survives the round trip through the url unchanged, so a
  // filter an operator can type is a filter they can share.
  it('round-trips a query full of punctuation through the url', () => {
    const filter = { query: 'role=web,env=prod', status: 'all' as const }

    expect(fromSearchParams(toSearchParams(filter))).toEqual(filter)
  })
})

// What a url can actually carry, as opposed to what the type says. The fleet
// page reads its filter straight out of the query string, so every reading here
// is reachable by editing the address bar.
describe('a filter read off a url somebody edited', () => {
  it('reads a whitespace-only query as no filter at all', () => {
    // Not cosmetic. The page decides between "no agents yet" and "no agents
    // match your filters" on whether this string is empty, and it decides
    // whether to offer a clear-filters link on the same test - so `?q=%20`
    // used to render "400 of 400 shown" beside a link that appeared to do
    // nothing, because the filter it would clear was already matching
    // everything.
    expect(fromSearchParams({ q: '   ' })).toEqual({ query: '', status: 'all' })
  })

  // `?q=web&q=db` arrives as an array, and the page rendered as a blank screen:
  // `.trim()` threw, the router's error boundary swallowed it, and an operator
  // got nothing at all. Surviving as "no query" is the only reading available -
  // there is no honest way to choose one of two conflicting filters.
  it('survives a repeated parameter rather than throwing the page away', () => {
    const repeated = { q: ['web', 'db'] } as unknown as { q?: string }

    expect(() => fromSearchParams(repeated)).not.toThrow()
    expect(fromSearchParams(repeated).query).toBe('')
  })

  it('survives a repeated status the same way', () => {
    const repeated = { status: ['online', 'offline'] } as unknown as { status?: string }

    expect(fromSearchParams(repeated).status).toBe('all')
  })

  // The compound and drift filters are the two whose spelling contains a space,
  // which is the part a url encodes and a hand-edit gets wrong.
  it.each([
    ['not reporting', NOT_REPORTING],
    ['behind config', BEHIND_CONFIG],
  ])('reads %s back out of the url intact', (_label, status) => {
    expect(fromSearchParams({ status }).status).toBe(status)
  })

  it('does not accept a status that is merely a prefix of a real one', () => {
    expect(fromSearchParams({ status: 'not' }).status).toBe('all')
    expect(fromSearchParams({ status: 'online ' }).status).toBe('all')
    expect(fromSearchParams({ status: 'ONLINE' }).status).toBe('all')
  })
})

// The fleet list compiles the filter once per pass and reuses the predicate over
// every agent; `matches` is the one-agent form of the same thing. Pinned against
// each other over every status and a spread of queries, so the compiled path the
// page uses can never select a different set from the one the tests above
// describe through `matches`.
describe('compileFilter', () => {
  const SOURCE = 'a701ba3'
  const fleet: Agent[] = [
    { ...agent('web-01', {}, 'online'), converged_sha: SOURCE },
    { ...agent('db-01', {}, 'offline'), converged_sha: '0000000' },
    { ...agent('cache-01', {}, 'unreachable'), id: 'A7F3C2D1' },
    agent('WEB-PROD-02', {}, 'online'),
  ]
  const statuses = [
    'all',
    'online',
    'offline',
    'unreachable',
    NOT_REPORTING,
    BEHIND_CONFIG,
  ] as const
  const queries = ['', '  ', 'web', ' WEB ', 'a7f3', '01 a7', 'nothing']

  it('selects exactly what matches selects, for every status and query', () => {
    for (const status of statuses) {
      for (const query of queries) {
        for (const sha of [SOURCE, undefined]) {
          const filter = { query, status }
          const keep = compileFilter(filter, sha)
          expect(fleet.filter(keep)).toEqual(fleet.filter((a) => matches(a, filter, sha)))
        }
      }
    }
  })

  it('is usable directly as an Array.filter callback', () => {
    const keep = compileFilter({ query: 'web', status: 'online' })
    expect(fleet.filter(keep).map((a) => a.name)).toEqual(['web-01', 'WEB-PROD-02'])
  })
})
