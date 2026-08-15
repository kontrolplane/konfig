import { describe, expect, it } from 'vitest'
import { agentsMatching, matchesSelector, requirementSummary, selectorSummary } from './selector'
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
    // The asymmetry that matters: `equals` needs the fact present, `not_equals`
    // is satisfied by its absence. Getting this backwards silently widens a
    // selector to hosts that never reported the fact.
    const equals = selector({ fact: 'role', operator: 'equals', value: 'web' })
    const notEquals = selector({ fact: 'role', operator: 'not_equals', value: 'web' })

    expect(matchesSelector(equals, {})).toBe(false)
    expect(matchesSelector(notEquals, {})).toBe(true)
    expect(matchesSelector(notEquals, { role: 'db' })).toBe(true)
    expect(matchesSelector(notEquals, { role: 'web' })).toBe(false)
  })

  it('matches globs the way path.Match does, not as a regexp', () => {
    const glob = (value: string) => selector({ fact: 'hostname', operator: 'matches', value })

    expect(matchesSelector(glob('web-*'), { hostname: 'web-01' })).toBe(true)
    expect(matchesSelector(glob('web-*'), { hostname: 'db-01' })).toBe(false)
    // `*` stops at a separator, which is what makes this path.Match and not a
    // regexp `.*`.
    expect(matchesSelector(glob('a/*'), { hostname: 'a/b' })).toBe(true)
    expect(matchesSelector(glob('a/*'), { hostname: 'a/b/c' })).toBe(false)
    // `?` is exactly one character, `[...]` is a class.
    expect(matchesSelector(glob('web-0?'), { hostname: 'web-01' })).toBe(true)
    expect(matchesSelector(glob('web-0?'), { hostname: 'web-012' })).toBe(false)
    expect(matchesSelector(glob('web-[0-9]'), { hostname: 'web-7' })).toBe(true)
    expect(matchesSelector(glob('web-[0-9]'), { hostname: 'web-x' })).toBe(false)
    // A pattern is anchored: a substring does not match.
    expect(matchesSelector(glob('web'), { hostname: 'web-01' })).toBe(false)
    // An unterminated class is a bad pattern, not a match.
    expect(matchesSelector(glob('web-[0-9'), { hostname: 'web-7' })).toBe(false)
    // A regexp metacharacter is a literal here.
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
    // A controlplane speaking a newer selector language must not have the console
    // report a wider fleet than will actually converge.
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

    // An empty selector reaches everything, including the agent that has reported
    // nothing yet.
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
    expect(
      selectorSummary(
        selector(
          { fact: 'role', operator: 'equals', value: 'web' },
          { fact: 'env', operator: 'exists' },
        ),
      ),
    ).toBe('role equals web, env exists')
  })
})
