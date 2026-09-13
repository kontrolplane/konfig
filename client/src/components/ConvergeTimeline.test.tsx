import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { ConvergeTimeline, SegmentDetail, type ConvergeMark } from './ConvergeTimeline'
import { TooltipProvider } from '@/components/ui/tooltip'

// The timeline's whole job is staying readable at the densities a real fleet
// produces. An agent converging every half hour for a week is ~350 marks in one
// lane, which is where the line chart this replaced turned into a smear, so the
// slot collapsing is the behaviour worth pinning down.

const NOW = Date.parse('2026-09-07T12:00:00Z')
const MINUTE = 60_000

function draw(marks: ConvergeMark[]) {
  return renderToStaticMarkup(
    <TooltipProvider>
      <ConvergeTimeline marks={marks} now={NOW} />
    </TooltipProvider>,
  )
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
    // The screen-reader read-out is the only statement of the lane for anyone
    // not reading the colours, so it has to state the collapsed slot's outcome.
    expect(html).toContain('0 periods that changed something and 1 that failed')
  })

  // A slot's marks and its touched count were computed and then read by nothing
  // - the dashboard's headline instrument drew a red stretch with no route to
  // the converge behind it. These hold the route open.
  it('makes every segment a hover target rather than an undrillable stripe', () => {
    const html = draw(converges(3, 120))

    // One trigger per segment, plus the lane label's own.
    expect(html.split('data-slot="tooltip-trigger"').length - 1).toBe(4)
  })

  it('names the converges a segment collapsed, with what each one did', () => {
    // Real now, not the fixed NOW the chart is drawn against: SegmentDetail
    // renders relativeTime, which reads the wall clock.
    const at = new Date(Date.now() - 60 * MINUTE).toISOString()
    const marks: ConvergeMark[] = [
      { id: 'a', agent: 'web-01', time: at, changed: 0, failed: 0, unchanged: 34 },
      { id: 'b', agent: 'web-01', time: at, changed: 2, failed: 1, unchanged: 31 },
    ]
    const html = renderToStaticMarkup(
      <SegmentDetail
        agent="web-01"
        segment={{ from: 0, to: 0.1, outcome: 'failed', marks, touched: 3 }}
      />,
    )

    // Which agent, when, and what it did - the three things the lane cannot say
    // on its own.
    expect(html).toContain('web-01')
    expect(html).toContain('1h ago')
    expect(html).toContain('2 converges')
    expect(html).toContain('3 resources touched')
    expect(html).toContain('2 changed, 1 failed')
    // A converge that changed nothing still reports what it checked: a lane
    // segment looks the same for "nothing to do" and for "no data".
    expect(html).toContain('34 resources, nothing to do')
  })

  it('stops listing a dense slot rather than rendering a page of converges', () => {
    const marks: ConvergeMark[] = Array.from({ length: 9 }, (_, i) => ({
      id: `d${i}`,
      agent: 'web-01',
      time: new Date(Date.now() - (60 + i) * MINUTE).toISOString(),
      changed: 0,
      failed: 0,
      unchanged: 34,
    }))
    const html = renderToStaticMarkup(
      <SegmentDetail
        agent="web-01"
        segment={{ from: 0, to: 0.1, outcome: 'unchanged', marks, touched: 0 }}
      />,
    )

    expect(html).toContain('3 earlier in this slot not listed')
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

  it('states the agents it could not draw outside the aria-hidden chrome', () => {
    const marks = ['a', 'b', 'c'].flatMap((agent) =>
      converges(2, 30).map((mark) => ({ ...mark, id: `${agent}${mark.id}`, agent })),
    )
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <ConvergeTimeline marks={marks} now={NOW} maxLanes={1} />
      </TooltipProvider>,
    )

    // The count is content, not decoration: a reader told about one lane has to
    // be told that two more exist.
    const notShown = html.indexOf('2 more agents not shown')
    const chromeEnd = html.indexOf('aria-hidden="true"')

    expect(notShown).toBeGreaterThan(-1)
    expect(html.slice(chromeEnd, notShown)).toContain('</div>')
  })

  it('draws the instrument empty rather than a line of text when nothing has reported', () => {
    const html = draw([])

    // The panel a fleet with no converges yet sees has to be the same panel it
    // sees afterwards, minus the data: axis, rails and legend present, no marks.
    expect(html).toContain('waiting for converge activity')
    expect(glyphs(html)).toBe(0)
    expect(html).toContain('unchanged')
    // Five axis ticks (times are local, so count the labels rather than match
    // one), and a rail per empty lane.
    expect(html.split('tabular-nums').length - 1).toBe(5)
    expect(html.split('bg-border"').length - 1).toBe(3)
    // The gridlines are the only thing tying a segment to the tick labels under
    // it, and bg-border/50 resolved to 5% white on the dark card - nothing at
    // all. They read in both themes now, so they must not go back to --border.
    expect(html).not.toContain('bg-border/50')
    expect(html).toContain('bg-foreground/10')
  })
})
