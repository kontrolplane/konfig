import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import type { ConvergeSummary } from '@/lib/api/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConvergeCounts } from './ConvergeCounts'

// The most consequential misreport available in this console is a count of zero
// that came from a query nobody answered. "0 not applied" is the shape of good
// news, so a fleet list rendering it for a roll-up that failed vouches for two
// hundred hosts on the strength of a request that never landed.
//
// Four facts, four readings, and three of them used to be one:
//
//   - the roll-up is in flight. Nothing is known yet.
//   - the roll-up failed. Nothing is known, and it is the console that is
//     behind, not the host.
//   - the controlplane holds no converge for this agent. A real fleet state, and
//     the one here worth chasing.
//   - a converge is on record. The counts.
//
// The middle two both arrive as `summary === undefined`, so before `loading` and
// `error` existed both of them said "not converged" - which sent an operator to
// re-enrol or re-dispatch a host whose converge had in fact run fine.

const summary = (fields: Partial<ConvergeSummary>): ConvergeSummary => ({
  changed: 0,
  managed: 0,
  not_applied: 0,
  converged_at: '2026-08-26T08:00:00Z',
  ...fields,
})

function raw(element: React.ReactElement): string {
  return renderToStaticMarkup(<TooltipProvider>{element}</TooltipProvider>)
}

function body(element: React.ReactElement): string {
  return raw(element)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const NOT_CONVERGED = 'not converged'
const UNAVAILABLE = 'convergence unavailable'

describe('a roll-up that has not answered', () => {
  it('says it is loading, and does not claim the host has never converged', () => {
    const markup = raw(<ConvergeCounts loading />)

    expect(body(<ConvergeCounts loading />)).toContain('loading convergence')
    expect(body(<ConvergeCounts loading />)).not.toContain(NOT_CONVERGED)
    // §2: the element whose content is being swapped carries aria-busy, and the
    // grey bar itself is decoration.
    expect(markup).toContain('aria-busy="true"')
    expect(markup).toContain('aria-hidden="true"')
  })
})

describe('a roll-up that failed', () => {
  // The test this file exists for.
  it('reads as unknown rather than as a healthy machine', () => {
    const failed = body(<ConvergeCounts error />)

    expect(failed).toBe(UNAVAILABLE)
    // Not zero of anything. A count is a claim, and there is nothing here to
    // claim it from.
    expect(failed).not.toContain('0')
    expect(failed).not.toContain('unchanged')
    expect(failed).not.toContain('changed')
    // Not "not converged" either: that is a statement about the fleet, and this
    // is a statement about the console.
    expect(failed).not.toContain(NOT_CONVERGED)
  })

  // A failed read and a genuinely absent converge both hand this component
  // `summary === undefined`, so the flag has to win over the shape.
  it('outranks the absent summary it arrives with', () => {
    expect(body(<ConvergeCounts error summary={undefined} />)).toBe(UNAVAILABLE)
  })
})

describe('a converge on record', () => {
  it('says unchanged, with the size of the host behind it', () => {
    const quiet = body(<ConvergeCounts summary={summary({ managed: 42 })} />)

    expect(quiet).toContain('unchanged')
    expect(quiet).toContain('42 managed')
    expect(quiet).not.toContain(UNAVAILABLE)
    expect(quiet).not.toContain(NOT_CONVERGED)
  })

  // §2: colour is never the only carrier. Each count is a word as well as a hue,
  // and the icon beside it is aria-hidden precisely because the word already
  // says it.
  it('carries a word beside every count, not only a colour', () => {
    const markup = raw(<ConvergeCounts summary={summary({ changed: 3, not_applied: 2 })} />)
    const text = body(<ConvergeCounts summary={summary({ changed: 3, not_applied: 2 })} />)

    expect(text).toContain('3 changed')
    expect(text).toContain('2 not applied')
    expect(markup).toContain('text-success')
    expect(markup).toContain('text-destructive')
    // §4: these poll, so the digits must not shift the sentence under a reader.
    expect(markup).toContain('tabular-nums')
  })
})

describe('the four readings are four', () => {
  // A component that throws renders as '' and would satisfy every negative
  // assertion above, so the readings are also asserted against each other.
  it('never renders two of them the same', () => {
    const readings = [
      body(<ConvergeCounts loading />),
      body(<ConvergeCounts error />),
      body(<ConvergeCounts />),
      body(<ConvergeCounts summary={summary({ changed: 1, managed: 9 })} />),
    ]

    expect(readings.every((reading) => reading.length > 0)).toBe(true)
    expect(new Set(readings).size).toBe(4)
  })
})

// The fleet list renders this component inside a card-wide `<Link>`, and
// HintTooltip is deliberately a real `<button>` (its own comment records the
// focusable span it replaced). A button inside an anchor is interactive content
// nested in interactive content: invalid HTML, undefined activation behaviour,
// and two extra tab stops on every card - 600 instead of 200 across a full
// fleet, which is precisely the cost `RowLink`/`RowName` exist to avoid.
//
// `hints={false}` has to drop the control without dropping the sentence, so
// both halves are asserted: no button, and the explanation still readable.
describe('hints inside an anchor', () => {
  const unchanged = summary({ changed: 0, managed: 9, not_applied: 0 })
  const changed = summary({ changed: 1, managed: 9, not_applied: 0 })

  it.each([
    ['the unchanged reading', unchanged],
    ['the counts reading', changed],
  ])('emits no button for %s when hints are off', (_label, fields) => {
    const markup = raw(<ConvergeCounts summary={fields} hints={false} />)

    expect(markup.length).toBeGreaterThan(0)
    expect(markup).not.toContain('<button')
  })

  it('keeps the explanation as text a screen reader still reaches', () => {
    const markup = raw(<ConvergeCounts summary={unchanged} hints={false} />)

    expect(markup).toContain('sr-only')
    expect(body(<ConvergeCounts summary={unchanged} hints={false} />)).toContain(
      'already in the desired state',
    )
  })

  // The default is the other way round, because the agent detail page renders
  // this outside any anchor and the tooltip is worth having there.
  it('still uses a button by default', () => {
    expect(raw(<ConvergeCounts summary={unchanged} />)).toContain('<button')
  })
})
