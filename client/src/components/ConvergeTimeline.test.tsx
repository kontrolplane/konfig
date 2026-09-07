import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { ConvergeTimeline, type ConvergeMark } from './ConvergeTimeline'

// The timeline's whole job is staying readable at the densities a real fleet
// produces. An agent converging every half hour for a week is ~350 marks in one
// lane, which is where the line chart this replaced turned into a smear, so the
// slot collapsing is the behaviour worth pinning down.

const NOW = Date.parse('2026-09-07T12:00:00Z')
const MINUTE = 60_000

function draw(marks: ConvergeMark[]) {
  return renderToStaticMarkup(<ConvergeTimeline marks={marks} now={NOW} />)
}

// Every drawn slot carries data-mark, so counting it counts marks without
// depending on the shape or colour each outcome happens to use.
function glyphs(html: string) {
  return html.split('data-mark=').length - 1
}

function converges(count: number, everyMinutes: number, over: Partial<ConvergeMark> = {}) {
  return Array.from({ length: count }, (_, i) => ({
    id: `c${i}`,
    agent: 'web-01',
    time: new Date(NOW - (count - i) * everyMinutes * MINUTE).toISOString(),
    changed: 0,
    failed: 0,
    unchanged: 34,
    ...over,
  }))
}

describe('ConvergeTimeline', () => {
  it('collapses a week of half-hourly converges into a readable number of marks', () => {
    const html = draw(converges(351, 28))

    // 351 marks on an 800px track is one every ~2px. Slot collapsing has to
    // bring that under the slot count, or the lane is a solid bar.
    expect(glyphs(html)).toBeLessThanOrEqual(96)
    expect(glyphs(html)).toBeGreaterThan(0)
  })

  it('draws unchanged converges rather than hiding them', () => {
    const html = draw(converges(3, 120))

    expect(glyphs(html)).toBe(3)
    expect(html).toContain('data-mark="unchanged"')
    expect(html).toContain('bg-success')
  })

  it('reports the worst outcome in a slot that holds several converges', () => {
    // Same instant, so both land in one slot: the failure has to win.
    const at = new Date(NOW - 60 * MINUTE).toISOString()
    const html = draw([
      { id: 'a', agent: 'web-01', time: at, changed: 0, failed: 0, unchanged: 34 },
      { id: 'b', agent: 'web-01', time: at, changed: 2, failed: 1, unchanged: 31 },
    ])

    expect(glyphs(html)).toBe(1)
    expect(html).toContain('bg-destructive')
    // Tooltip bodies are not in static markup (Radix renders them on open), so
    // the screen-reader read-out is what states the collapsed slot's outcome -
    // and it is the thing that has to stay correct anyway.
    expect(html).toContain('0 periods that changed something and 1 that failed')
  })

  it('stops the rail where reporting stopped, so silence is visible', () => {
    // Reported for an hour, then went quiet six hours ago.
    const marks = Array.from({ length: 4 }, (_, i) => ({
      id: `q${i}`,
      agent: 'db-03',
      time: new Date(NOW - (420 - i * 20) * MINUTE).toISOString(),
      changed: 0,
      failed: 0,
      unchanged: 34,
    }))

    const width = /width:([\d.]+)%/.exec(draw(marks))

    expect(width).not.toBeNull()
    // The rail must not span the window; the bare remainder is the gap.
    expect(Number(width?.[1])).toBeLessThan(100)
  })
})
