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

// The ordering is read as provenance, so it has to be the same answer for
// everybody. These are the ways it silently stopped being that.
describe('the order is the same answer every time it is asked', () => {
  // `localeCompare` with no locale argument resolves against the *runtime's*
  // default locale, and that is not a detail: with a Swedish locale `ö` sorts
  // after `z`, with an English one beside `o`. Two operators looking at the same
  // fleet were told different profiles won the same conflict, and neither had
  // any way to know the console was answering from their own browser settings.
  it("does not depend on the reader's locale", () => {
    const sorted = [layer('west', 10), layer('öst', 10)].sort(layerOrder)

    expect(sorted.map((l) => l.name)).toEqual(['öst', 'west'])
  })

  // And the opposite trap: the fix is not to compare the raw strings. Code-point
  // order puts every capitalised name ahead of every lowercase one, which is not
  // what `ORDER BY name ASC` answers on a UTF-8 cluster - so a fleet with a
  // profile called `Base` would have been told `Base` is applied first when the
  // controlplane applies it second.
  it('is not code-point order, which disagrees with the database on a capital', () => {
    const sorted = [layer('apply', 10), layer('Base', 10)].sort(layerOrder)

    expect(sorted.map((l) => l.name)).toEqual(['apply', 'Base'])
    // Spelled out so this cannot pass on a comparator that happens to agree for
    // this pair while comparing raw strings: `'Base' < 'apply'` is true.
    expect('Base' < 'apply').toBe(true)
  })

  // priority is `int` server-side and non-optional, but a column added to
  // pkg/types tomorrow, a partial response, or a hand-built object in a test
  // reaches this comparator as undefined - and `undefined - 10` is NaN. A
  // comparator returning NaN leaves Array.sort's output implementation-defined:
  // the same array can order differently on two engines, which is the one
  // failure mode a provenance display cannot survive.
  it('never returns NaN, whatever the priorities are', () => {
    const broken = { name: 'broken', priority: undefined as unknown as number }

    expect(Number.isNaN(layerOrder(broken, layer('a', 10)))).toBe(false)
    expect(Number.isNaN(layerOrder(broken, { ...broken, name: 'other' }))).toBe(false)
    // It falls through to the name, which is the only ordering left that is
    // still deterministic.
    expect(layerOrder(broken, { ...broken, name: 'other' })).toBeLessThan(0)
  })

  // Every arrangement of the same set, not just forwards and backwards: the
  // wire's order is whatever the response gave, and a comparator with any
  // inconsistency in it (a tie returning 0 for pairs that are not equal, a
  // NaN) lets that order decide the winner.
  it('gives one answer from all six arrangements of three layers', () => {
    const layers = [layer('alpha', 10), layer('Beta', 10), layer('gamma', 5)]
    const permutations = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]

    const answers = new Set(
      permutations.map((order) =>
        order
          .map((i) => layers[i])
          .sort(layerOrder)
          .map((l) => l.name)
          .join(' '),
      ),
    )

    expect([...answers]).toEqual(['gamma alpha Beta'])
  })
})

// A stack, not a pair. The pages built on this ask two questions of the same
// set - "in what order are these applied" (the numbered list) and "does this one
// override that one" (the note on a row) - and the two are read side by side, so
// an implementation where they disagree tells an operator the third row wins
// while the row itself says it is overridden.
describe('a key declared by every layer in a stack', () => {
  const stack = [
    layer('base', 10),
    layer('Region', 20),
    layer('override', 20),
    layer('hotfix', 100),
  ]

  it('is decided by the layer applied last', () => {
    const applied = [...stack].sort(layerOrder)

    expect(applied.map((l) => l.name)).toEqual(['base', 'override', 'Region', 'hotfix'])
    expect(applied.at(-1)?.name).toBe('hotfix')
  })

  // The consistency check between the two readings, over every pair rather than
  // the two pairs somebody thought to write out. `winsOver` with its arguments
  // swapped, or comparing names before priority, passes plenty of single
  // assertions and fails here.
  it('has winsOver agree with the applied order for every pair in it', () => {
    const applied = [...stack].sort(layerOrder)

    for (let earlier = 0; earlier < applied.length; earlier++) {
      for (let later = earlier + 1; later < applied.length; later++) {
        const a = applied[earlier]
        const b = applied[later]
        expect(winsOver(b, a)).toBe(true)
        expect(winsOver(a, b)).toBe(false)
      }
    }
  })

  // A key no layer declares, and a stack with nothing in it, are the two inputs
  // a caller reaches for the winner of without checking. Neither is an error and
  // neither has a winner: `at(-1)` of an empty sort is undefined, so a page that
  // renders "decided by <name>" has to have handled the absence.
  it('has no winner when the stack is empty', () => {
    expect([...[]].sort(layerOrder).at(-1)).toBeUndefined()
  })

  it('is decided by the only layer there is when there is one', () => {
    expect([layer('only', 0)].sort(layerOrder).at(-1)?.name).toBe('only')
  })
})
