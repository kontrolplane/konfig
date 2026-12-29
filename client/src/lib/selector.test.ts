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

// The wire omits an empty expected value, and that used to invert the answer.
//
// `pkg/types.Requirement` tags the field `json:"value,omitempty"` over a Go
// `string`, so a requirement written against an empty fact value - `env == ""`,
// `env != ""` - marshals with `value` *absent*, and the generated type says
// `value?: string` for exactly that reason. Comparing a fact against `undefined`
// then gave the opposite of what the controlplane gives, in both directions:
// `equals` could never hold, so the console predicted nothing for an operation
// that lands on every agent whose fact is empty; and `not_equals` always held,
// so the console listed agents the controlplane excludes. The second reading is
// the one that gets an operator to press the button.
//
// The expected values below were taken from Go: pkg/targeting.requirementHolds
// and pkg/types.Requirement transcribed verbatim, `omitempty` tag included, run
// over the same JSON. They belong in selector-parity.json so TestSelectorParity
// enforces them from the Go side too - that file is shared with the server and
// is not this scope's to edit.
describe('an absent `value`, which is how an empty one arrives', () => {
  const req = (requirement: Record<string, unknown>) =>
    ({ requirements: [requirement] }) as unknown as Selector

  it('reads an absent value as the empty string, the way Go reads its zero value', () => {
    // equals: present and equal to "" holds; a set fact does not; absent does not.
    expect(matchesSelector(req({ fact: 'env', operator: 'equals' }), { env: '' })).toBe(true)
    expect(matchesSelector(req({ fact: 'env', operator: 'equals' }), { env: 'prod' })).toBe(false)
    expect(matchesSelector(req({ fact: 'env', operator: 'equals' }), {})).toBe(false)

    // not_equals: only a fact that is actually something other than "" holds -
    // and an absent fact reads as "" server-side, so it does not.
    expect(matchesSelector(req({ fact: 'env', operator: 'not_equals' }), { env: 'prod' })).toBe(
      true,
    )
    expect(matchesSelector(req({ fact: 'env', operator: 'not_equals' }), { env: '' })).toBe(false)
    expect(matchesSelector(req({ fact: 'env', operator: 'not_equals' }), {})).toBe(false)

    // The same requirement written with the field present and empty has to give
    // the same answers, because on the wire these are the same requirement.
    expect(matchesSelector(req({ fact: 'env', operator: 'equals', value: '' }), { env: '' })).toBe(
      true,
    )
    expect(
      matchesSelector(req({ fact: 'env', operator: 'not_equals', value: '' }), { env: 'prod' }),
    ).toBe(true)
    expect(matchesSelector(req({ fact: 'env', operator: 'not_equals', value: '' }), {})).toBe(false)
  })

  it('treats an absent glob as the empty pattern, which matches only an empty value', () => {
    expect(matchesSelector(req({ fact: 'env', operator: 'matches' }), { env: '' })).toBe(true)
    expect(matchesSelector(req({ fact: 'env', operator: 'matches' }), { env: 'prod' })).toBe(false)
  })

  it('matches nothing for `in` with no values, however the field arrived', () => {
    expect(matchesSelector(req({ fact: 'env', operator: 'in' }), { env: 'prod' })).toBe(false)
    expect(matchesSelector(req({ fact: 'env', operator: 'in', values: [] }), { env: 'prod' })).toBe(
      false,
    )
    // An empty string *listed* is a real member, not an absent value.
    expect(
      matchesSelector(req({ fact: 'env', operator: 'in', values: ['', 'prod'] }), { env: '' }),
    ).toBe(true)
  })
})

// The shapes an operator can actually write, and the ones a malformed document
// can produce. Every expectation here was taken from the Go transcription
// described above; a selector targets machines, so "probably right" is not a
// standard this file can hold itself to.
describe('the selectors that decide which machines an operation runs on', () => {
  const req = (...requirements: Record<string, unknown>[]) =>
    ({ requirements }) as unknown as Selector

  // Nothing is trimmed, on either side of the comparison. Go compares raw map
  // keys and raw strings, so a fact or a value with stray whitespace is a
  // different fact and a different value - and a console that helpfully trimmed
  // would show an operator a matched set the controlplane does not agree with.
  it('does not trim whitespace off a fact name or a value', () => {
    expect(
      matchesSelector(req({ fact: 'env', operator: 'equals', value: ' prod' }), {
        env: 'prod',
      }),
    ).toBe(false)
    expect(matchesSelector(req({ fact: ' env', operator: 'exists' }), { env: 'prod' })).toBe(false)
    expect(matchesSelector(req({ fact: 'env', operator: 'exists' }), { env: '  ' })).toBe(true)
  })

  // A fact value is opaque: it is whatever the agent reported. `=`, `,`, `|` and
  // spaces have no meaning to the matcher, only to the summaries that render it.
  it('treats a value as opaque, whatever punctuation is in it', () => {
    for (const value of ['a=b', 'a, b', 'a|b', 'a b', '=', ',', '  ', 'a\\b']) {
      expect(matchesSelector(req({ fact: 'cmd', operator: 'equals', value }), { cmd: value })).toBe(
        true,
      )
      expect(
        matchesSelector(req({ fact: 'cmd', operator: 'equals', value }), { cmd: `${value}x` }),
      ).toBe(false)
    }
  })

  // Two requirements on one fact are ANDed like any others, so a contradictory
  // pair matches nothing rather than the first or the last one winning. Worth
  // pinning because a de-duplicating implementation - keyed by fact, as a map -
  // would quietly answer something else.
  it('ANDs duplicate requirements on one fact rather than letting one win', () => {
    expect(
      matchesSelector(
        req(
          { fact: 'env', operator: 'equals', value: 'prod' },
          { fact: 'env', operator: 'exists' },
        ),
        { env: 'prod' },
      ),
    ).toBe(true)
    expect(
      matchesSelector(
        req(
          { fact: 'env', operator: 'equals', value: 'prod' },
          { fact: 'env', operator: 'equals', value: 'staging' },
        ),
        { env: 'prod' },
      ),
    ).toBe(false)
    expect(
      matchesSelector(
        req(
          { fact: 'env', operator: 'equals', value: 'prod' },
          { fact: 'env', operator: 'not_equals', value: 'prod' },
        ),
        { env: 'prod' },
      ),
    ).toBe(false)
  })

  // An operator the console does not know is a selector it cannot predict, and
  // the safe answer is "matches nothing" rather than "matches everything": an
  // over-broad prediction is what gets an operator to run an operation on a
  // fleet they did not mean to touch. `default:` gives that, and this pins it
  // for an empty and an absent operator too.
  it('matches nothing on an operator it cannot read', () => {
    expect(
      matchesSelector(req({ fact: 'env', operator: 'startswith', value: 'pro' }), { env: 'prod' }),
    ).toBe(false)
    expect(matchesSelector(req({ fact: 'env', operator: '' }), { env: 'prod' })).toBe(false)
    expect(matchesSelector(req({ fact: 'env' }), { env: 'prod' })).toBe(false)
    expect(
      matchesSelector(req({ fact: 'env', operator: 'EQUALS', value: 'prod' }), {
        env: 'prod',
      }),
    ).toBe(false)
  })

  // A fact name of "" is a lookup for a key no agent has, not a wildcard. The
  // JS version reads the fact through hasOwnProperty rather than a truthiness
  // check, which is what keeps a fact whose value is "" distinguishable from one
  // that is absent - the whole difference between `exists` and `equals ""`.
  it('looks an empty fact name up literally rather than treating it as a wildcard', () => {
    expect(matchesSelector(req({ fact: '', operator: 'exists' }), { env: 'prod' })).toBe(false)
    expect(matchesSelector(req({ fact: '', operator: 'exists' }), { '': '' })).toBe(true)
  })

  // A glob path.Match calls malformed is an error server-side, and an error is
  // not a match. A JS character class is more forgiving than Go's, so each of
  // these translated to a regexp that matched happily while the controlplane
  // matched nothing - the console showing agents in a set the operation will
  // never reach. Verified against Go's path.Match directly, not inferred.
  it('refuses a glob path.Match would call malformed', () => {
    const glob = (value: string, hostname: string) =>
      matchesSelector(req({ fact: 'h', operator: 'matches', value }), { h: hostname })

    expect(glob('[a-', 'a')).toBe(false) // unterminated class
    expect(glob('[-a]', 'a')).toBe(false) // a leading dash is not a literal
    expect(glob('[-a]', '-')).toBe(false)
    expect(glob('[a-]', 'a')).toBe(false) // a range with no upper bound
    expect(glob('[a-]', '-')).toBe(false)
    expect(glob('[^]', '^')).toBe(false) // `]` closes nothing in first position
    expect(glob('[]', 'x')).toBe(false)
    expect(glob('[]]', ']')).toBe(false)
    expect(glob('a\\', 'a\\')).toBe(false) // a trailing escape with nothing to escape
  })

  // And the malformed-looking globs that are in fact legal, so the guard above
  // did not simply start refusing character classes.
  it('still accepts the classes and escapes path.Match accepts', () => {
    const glob = (value: string, hostname: string) =>
      matchesSelector(req({ fact: 'h', operator: 'matches', value }), { h: hostname })

    expect(glob('[0-9]', '7')).toBe(true)
    expect(glob('[^0-9]', 'a')).toBe(true)
    expect(glob('[^0-9]', '7')).toBe(false)
    // An escaped `]` is a member of the class, not the end of it: `indexOf(']')`
    // used to stop here and read the rest of the pattern as literal text.
    expect(glob('[a\\]b]', ']')).toBe(true)
    expect(glob('[a\\]b]', 'b')).toBe(true)
    expect(glob('[a\\]b]', 'a]')).toBe(false)
    expect(glob('[a\\-z]', '-')).toBe(true) // an escaped dash is a literal
    expect(glob('[a\\-z]', 'b')).toBe(false)
    expect(glob('[\\^a]', '^')).toBe(true) // an escaped caret is not a negation
    expect(glob('\\*', '*')).toBe(true) // an escaped star is a literal star
    expect(glob('\\*', 'x')).toBe(false)
    expect(glob('[!0-9]', '5')).toBe(true) // `!` is not negation in path.Match
    expect(glob('[!0-9]', '!')).toBe(true)
  })

  // A `*` that crossed a separator would silently widen every hostname and path
  // selector in the console, which is the single most likely way for this file
  // to target more machines than the controlplane will.
  it('keeps a star inside one path segment', () => {
    const glob = (value: string, path: string) =>
      matchesSelector(req({ fact: 'p', operator: 'matches', value }), { p: path })

    expect(glob('*', 'a')).toBe(true)
    expect(glob('*', 'a/b')).toBe(false)
    expect(glob('*', '')).toBe(true)
    expect(glob('?', '/')).toBe(false)
    expect(glob('*.hcl', 'web.hcl')).toBe(true)
    expect(glob('*.hcl', 'profiles/web.hcl')).toBe(false)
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

  // A glob is compiled once and reused across the fleet. The reuse must not
  // leak between patterns or between agents: a shared RegExp with state (the
  // `g` flag's lastIndex) would answer every other agent wrongly, and a cache
  // keyed on the wrong thing would hand one pattern's answer to another.
  it('answers every agent the same way when a glob is reused across the fleet', () => {
    const fleet = Array.from({ length: 50 }, (_, i) =>
      agent(`node-${i}`, { host: i % 2 === 0 ? `web-${i}` : `db-${i}` }),
    )
    const web = selector({ fact: 'host', operator: 'matches', value: 'web-*' })
    const db = selector({ fact: 'host', operator: 'matches', value: 'db-*' })

    expect(agentsMatching(web, fleet)).toHaveLength(25)
    expect(agentsMatching(db, fleet)).toHaveLength(25)
    // Asked again, after the other pattern has been through the cache.
    expect(agentsMatching(web, fleet).every((a) => (a.facts?.host ?? '').startsWith('web-'))).toBe(
      true,
    )

    // A malformed glob stays a non-match however often it is asked.
    const bad = selector({ fact: 'host', operator: 'matches', value: 'web-[' })
    expect(agentsMatching(bad, fleet)).toHaveLength(0)
    expect(agentsMatching(bad, fleet)).toHaveLength(0)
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
