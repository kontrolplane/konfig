import { describe, expect, it } from 'vitest'

import { layerOrder, winsOver, type Layer } from './layering'

// Layering is the console's copy of a rule that lives in the controlplane's SQL
// (`ORDER BY priority ASC, name ASC`), and a copy of somebody else's ordering is
// the kind of thing that drifts silently: nothing fails, the page just tells an
// operator that the wrong profile wins a conflict. These tests pin the console's
// half against the sentence the query implements.
//
// The tie-break is the part worth having in a test at all. Equal priorities are
// not "unspecified" - the alphabetically later name is applied last and wins -
// and an implementation that dropped the name comparison would still pass every
// test that only ever used distinct priorities.

const layer = (name: string, priority: number): Layer => ({ name, priority })

describe('the order layers are applied in', () => {
  it('sorts by priority ascending, so the highest priority is applied last', () => {
    const sorted = [layer('c', 30), layer('a', 10), layer('b', 20)].sort(layerOrder)

    expect(sorted.map((l) => l.name)).toEqual(['a', 'b', 'c'])
  })

  it('breaks a tie on name, so equal priorities are not left to the array order', () => {
    const sorted = [layer('zebra', 10), layer('alpha', 10), layer('middle', 10)].sort(layerOrder)

    expect(sorted.map((l) => l.name)).toEqual(['alpha', 'middle', 'zebra'])
  })

  // The input arrives from the controlplane in whatever order the wire gave it,
  // so the same set must sort to the same answer from any starting arrangement.
  // A comparator that returned 0 for a tie would let the input order leak
  // through and make the winner depend on the response.
  it('gives the same answer whatever order the layers arrive in', () => {
    const layers = [layer('a', 10), layer('b', 10), layer('c', 5)]
    const forwards = [...layers].sort(layerOrder).map((l) => l.name)
    const backwards = [...layers]
      .reverse()
      .sort(layerOrder)
      .map((l) => l.name)

    expect(forwards).toEqual(backwards)
    expect(forwards).toEqual(['c', 'a', 'b'])
  })

  // Priorities are operator-chosen integers with nothing stopping them being
  // negative, and a comparator written as a boolean subtraction rather than a
  // difference would get this backwards.
  it('handles negative priorities as ordinary numbers', () => {
    const sorted = [layer('a', 0), layer('b', -10), layer('c', 5)].sort(layerOrder)

    expect(sorted.map((l) => l.name)).toEqual(['b', 'a', 'c'])
  })

  it('is stable for a layer compared with itself', () => {
    expect(layerOrder(layer('a', 10), layer('a', 10))).toBe(0)
  })

  it('sorts an empty set and a single layer without complaint', () => {
    expect([].sort(layerOrder)).toEqual([])
    expect([layer('only', 1)].sort(layerOrder).map((l) => l.name)).toEqual(['only'])
  })
})

// winsOver is what the detail pages phrase as "overridden by": the question is
// never "which sorts first" but "if these two both set the same key, whose value
// does the agent end up with". Getting the argument order wrong here inverts
// every override notice on the page while every sort above still passes.
describe('which of two layers wins a conflict', () => {
  it('is the one with the higher priority', () => {
    const base = layer('base', 10)
    const override = layer('override', 20)

    expect(winsOver(override, base)).toBe(true)
    expect(winsOver(base, override)).toBe(false)
  })

  it('is the alphabetically later name when priorities are equal', () => {
    const early = layer('alpha', 10)
    const late = layer('zebra', 10)

    expect(winsOver(late, early)).toBe(true)
    expect(winsOver(early, late)).toBe(false)
  })

  // Priority beats the name, not the other way round: a layer named `alpha` at
  // priority 20 still wins over `zebra` at 10. An implementation that compared
  // names first would read as sensible and be wrong on every fleet that names
  // its overrides.
  it('lets priority beat the name rather than the reverse', () => {
    expect(winsOver(layer('alpha', 20), layer('zebra', 10))).toBe(true)
  })

  it('does not let a layer win over itself', () => {
    const self = layer('base', 10)

    expect(winsOver(self, self)).toBe(false)
  })
})
