import { describe, expect, it } from 'vitest'
import {
  agentsMatching,
  matchesSelector,
  requirementPredicate,
  requirementSummary,
  selectorSummary,
  summariseAgents,
} from './selector'
import type { Agent, Requirement, Selector } from './api/types'

// This file is a mirror of pkg/targeting.Matches, and a mirror that drifts is
// worse than no mirror: the console predicts which agents a profile reaches, a
// schedule fires on, or an orchestration step targets, and a divergence
// mispredicts a converge with no symptom anywhere. The cases below are the ones
// the Go matcher pins in pkg/targeting; `selector-parity.json` is the shared
// fixture both sides read, so neither can be changed alone.
import fixtures from './selector-parity.json'

const selector = (...requirements: Requirement[]): Selector => ({ requirements })

const agent = (name: string, facts: Record<string, string>): Agent => ({
  id: name,
  name,
  status: 'online',
  organisation_id: '00000000-0000-0000-0000-000000000000',
  last_seen: '2026-01-01T00:00:00Z',
  facts,
})

describe('matchesSelector', () => {
  it('matches every agent on an empty selector', () => {
    expect(matchesSelector(selector(), {})).toBe(true)
    expect(matchesSelector(selector(), { role: 'web' })).toBe(true)
  })

  it('ANDs every requirement', () => {
    const both = selector(
      { fact: 'role', operator: 'equals', value: 'web' },
      { fact: 'env', operator: 'equals', value: 'prod' },
    )
    expect(matchesSelector(both, { role: 'web', env: 'prod' })).toBe(true)
    expect(matchesSelector(both, { role: 'web', env: 'staging' })).toBe(false)
    expect(matchesSelector(both, { role: 'web' })).toBe(false)
  })

  it('treats an absent fact as not-equal, the way the controlplane does', () => {
    const equals = selector({ fact: 'role', operator: 'equals', value: 'web' })
    const notEquals = selector({ fact: 'role', operator: 'not_equals', value: 'web' })

    expect(matchesSelector(equals, {})).toBe(false)
    expect(matchesSelector(notEquals, {})).toBe(true)
    expect(matchesSelector(notEquals, { role: 'db' })).toBe(true)
    expect(matchesSelector(notEquals, { role: 'web' })).toBe(false)
  })

  // `*` stops at a separator, which is what makes this path.Match rather than a
  // regexp `.*`; `?` is exactly one character and `[...]` a class; a pattern is
  // anchored, so a substring does not match; an unterminated class is a bad
  // pattern rather than a match; and a regexp metacharacter is a literal here.
  it('matches globs the way path.Match does, not as a regexp', () => {
    const glob = (value: string) => selector({ fact: 'hostname', operator: 'matches', value })

    expect(matchesSelector(glob('web-*'), { hostname: 'web-01' })).toBe(true)
    expect(matchesSelector(glob('web-*'), { hostname: 'db-01' })).toBe(false)
    expect(matchesSelector(glob('a/*'), { hostname: 'a/b' })).toBe(true)
    expect(matchesSelector(glob('a/*'), { hostname: 'a/b/c' })).toBe(false)
    expect(matchesSelector(glob('web-0?'), { hostname: 'web-01' })).toBe(true)
    expect(matchesSelector(glob('web-0?'), { hostname: 'web-012' })).toBe(false)
    expect(matchesSelector(glob('web-[0-9]'), { hostname: 'web-7' })).toBe(true)
    expect(matchesSelector(glob('web-[0-9]'), { hostname: 'web-x' })).toBe(false)
    expect(matchesSelector(glob('web'), { hostname: 'web-01' })).toBe(false)
    expect(matchesSelector(glob('web-[0-9'), { hostname: 'web-7' })).toBe(false)
    expect(matchesSelector(glob('web.01'), { hostname: 'webX01' })).toBe(false)
    expect(matchesSelector(glob('web.01'), { hostname: 'web.01' })).toBe(true)
  })

  it('handles in and exists', () => {
    const oneOf = selector({ fact: 'role', operator: 'in', values: ['web', 'edge'] })
    expect(matchesSelector(oneOf, { role: 'edge' })).toBe(true)
    expect(matchesSelector(oneOf, { role: 'db' })).toBe(false)
    expect(matchesSelector(oneOf, {})).toBe(false)

    const exists = selector({ fact: 'role', operator: 'exists' })
    expect(matchesSelector(exists, { role: '' })).toBe(true)
    expect(matchesSelector(exists, {})).toBe(false)
  })

  it('refuses an operator it does not know rather than matching', () => {
    const unknown = { fact: 'role', operator: 'startswith', value: 'web' } as unknown as Requirement
    expect(matchesSelector(selector(unknown), { role: 'web' })).toBe(false)
  })
})

// The shared fixture: every case here is also run against pkg/targeting.Matches
// by TestSelectorParity in Go, so the two implementations cannot drift apart
// without one of them failing.
describe('parity with pkg/targeting', () => {
  it.each(fixtures.cases)('$name', ({ selector: requirements, facts, matches }) => {
    expect(
      matchesSelector({ requirements } as Selector, facts as unknown as Record<string, string>),
    ).toBe(matches)
  })
})

describe('agentsMatching', () => {
  it('filters the fleet and tolerates an agent with no facts', () => {
    const fleet = [
      agent('web-01', { role: 'web' }),
      agent('db-01', { role: 'db' }),
      { ...agent('new-01', {}), facts: undefined },
    ]
    const matched = agentsMatching(
      selector({ fact: 'role', operator: 'equals', value: 'web' }),
      fleet,
    )
    expect(matched.map((a) => a.name)).toEqual(['web-01'])

    expect(agentsMatching(selector(), fleet)).toHaveLength(3)
  })
})

describe('summaries', () => {
  it('reads a requirement back as words', () => {
    expect(requirementSummary({ fact: 'role', operator: 'equals', value: 'web' })).toBe(
      'role equals web',
    )
    expect(requirementSummary({ fact: 'role', operator: 'exists' })).toBe('role exists')
    expect(requirementSummary({ fact: 'role', operator: 'in', values: ['a', 'b'] })).toBe(
      'role in a|b',
    )
  })

  it('says an empty selector matches everything, rather than saying nothing', () => {
    expect(selectorSummary(selector())).toBe('all agents')
  })

  // Requirements are ANDed - matchesSelector needs every one to hold, as
  // pkg/targeting.Matches does - so the summary has to say "and". A comma alone
  // reads as a list of alternatives, which is the opposite of what runs, on a
  // card whose whole job is telling an operator which hosts a converge reaches.
  it('joins requirements with and, because every one of them has to hold', () => {
    expect(
      selectorSummary(
        selector(
          { fact: 'role', operator: 'equals', value: 'web' },
          { fact: 'env', operator: 'exists' },
        ),
      ),
    ).toBe('role equals web and env exists')
  })

  // Three or more keeps the serial commas and puts the "and" before the last,
  // so it still reads as one sentence rather than a run-on.
  it('keeps commas before the final and once there are three', () => {
    expect(
      selectorSummary(
        selector(
          { fact: 'role', operator: 'equals', value: 'web' },
          { fact: 'env', operator: 'exists' },
          { fact: 'tier', operator: 'equals', value: 'prod' },
        ),
      ),
    ).toBe('role equals web, env exists and tier equals prod')
  })
})

// The two exports the block above does not reach. Both are display-only, and
// both are the sort of thing a view quietly depends on the exact shape of.
describe('the remaining summaries', () => {
  // Used by the views that already show the fact in a column of its own, so it
  // is deliberately the predicate alone - a row reading "role | equals web"
  // rather than "role | role equals web".
  it('states a predicate without repeating the fact', () => {
    expect(requirementPredicate({ fact: 'role', operator: 'equals', value: 'web' })).toBe(
      'equals web',
    )
    expect(requirementPredicate({ fact: 'role', operator: 'exists' })).toBe('exists')
    expect(requirementPredicate({ fact: 'role', operator: 'in', values: ['a', 'b'] })).toBe(
      'in a|b',
    )
  })

  // A requirement whose value never arrived must not render a dangling operator
  // with a trailing space; and `in` with no values is still `in`, not a crash on
  // an undefined array.
  it('does not trail an operator with a missing value', () => {
    expect(requirementPredicate({ fact: 'role', operator: 'equals' })).toBe('equals')
    expect(requirementPredicate({ fact: 'role', operator: 'in' })).toBe('in ')
  })

  // Names while they are few enough to be worth reading, a count past that: a
  // selector landing on forty agents should not paste forty hostnames into a
  // sentence.
  it('names a small match and counts a large one', () => {
    const fleet = [agent('web-01', {}), agent('web-02', {}), agent('web-03', {})]

    expect(summariseAgents([])).toBe('')
    expect(summariseAgents(fleet.slice(0, 1))).toBe('web-01')
    expect(summariseAgents(fleet.slice(0, 2))).toBe('web-01 and web-02')
    expect(summariseAgents(fleet)).toBe('3 agents')
  })

  // The wire disagrees with the generated type, and this is where it bit.
  //
  // `Selector.requirements` is declared `Requirement[]`, but a nil slice in Go
  // marshals to `null` - and a selector with no requirements is the "matches
  // every agent" case, which is the most common selector there is. So the
  // cheapest selector to write produced the payload that threw a TypeError off
  // `.length` and `.every`. SelectorCard already carried a `?? []` guard, which
  // is how we know the shape reaches the client; these two did not.
  //
  // Cast because the type says this cannot happen. That is the point: the test
  // exists precisely because the type is not true of the wire yet.
  it('survives a selector whose requirements arrived as null', () => {
    const nullish = { requirements: null } as unknown as Selector

    expect(() => selectorSummary(nullish)).not.toThrow()
    expect(selectorSummary(nullish)).toBe('all agents')

    // An absent requirement list asks for nothing, and a selector that asks for
    // nothing matches everything - the same answer an empty list gives.
    expect(matchesSelector(nullish, {})).toBe(true)
    expect(matchesSelector(nullish, { role: 'web' })).toBe(true)
    expect(matchesSelector({ requirements: [] }, { role: 'web' })).toBe(true)
  })
})
