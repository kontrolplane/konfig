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

  it('lays out a history too long to spread onto the call stack', () => {
    // The window's start was found with `Math.min(...times)`, which throws a
    // RangeError once the array outgrows the engine's argument limit. A long
    // history has to degrade into a dense lane, never into a thrown panel.
    const html = draw(converges(200_000, 0.05))

    expect(glyphs(html)).toBeGreaterThan(0)
    expect(glyphs(html)).toBeLessThanOrEqual(96)
    expect(html).toContain('200000 converges in the')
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

  it('states the agents it could not draw outside the aria-hidden chrome', () => {
    const marks = ['a', 'b', 'c'].flatMap((agent) =>
      converges(2, 30).map((mark) => ({ ...mark, id: `${agent}${mark.id}`, agent })),
    )
    const html = renderToStaticMarkup(<ConvergeTimeline marks={marks} now={NOW} maxLanes={1} />)

    // The count is content, not decoration: a reader told about one lane has to
    // be told that two more exist.
    const notShown = html.indexOf('2 more agents not shown')
    // The chart wrapper specifically - `<div aria-hidden>`. Matching bare
    // `aria-hidden="true"` would now find the legend's first colour swatch,
    // which sits above everything and would make this assertion pass whatever
    // the paragraph's position was.
    const chromeEnd = html.indexOf('<div aria-hidden="true">')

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
  })

  // `Verdict` in the generated types is exhaustive - changed, unchanged,
  // skipped, failed - and `skipped` was declared on ConvergeMark and never
  // read, so a converge whose guards held reported the unchanged colour. That
  // is the one distinction the product is explicit about: unchanged means the
  // host was checked and was already right, skipped means it was not looked at.
  it('tells a guard-skipped converge apart from an unchanged one', () => {
    const clean = draw(converges(3, 120))
    const guarded = draw(converges(3, 120, { unchanged: 30, skipped: 4 }))

    expect(guarded).toContain('data-mark="skipped"')
    expect(guarded).not.toContain('data-mark="unchanged"')
    expect(clean).toContain('data-mark="unchanged"')
    expect(clean).not.toContain('data-mark="skipped"')
    // Both states render, so a component that threw (and rendered '') cannot
    // satisfy the two not.toContain above.
    expect(clean).not.toBe(guarded)
    expect(guarded).toContain('where a guard skipped something')
    expect(clean).not.toContain('where a guard skipped something')
  })

  it('files a converge that both changed and skipped under the skip', () => {
    // The skip is the line an operator has to go read; the change is the system
    // working. A run of nine changes and one skip must not read as routine.
    const html = draw([
      {
        id: 'a',
        agent: 'web-01',
        time: new Date(NOW - 30 * MINUTE).toISOString(),
        changed: 9,
        failed: 0,
        unchanged: 20,
        skipped: 1,
      },
    ])

    expect(html).toContain('data-mark="skipped"')
    expect(html).not.toContain('data-mark="changed"')
  })

  it('still files a run under the failure when it also skipped', () => {
    const html = draw(converges(1, 30, { changed: 1, failed: 2, skipped: 3 }))

    expect(html).toContain('data-mark="failed"')
    expect(html).not.toContain('data-mark="skipped"')
  })

  it('names every outcome in words, not only in colour', () => {
    const html = draw([])

    // The legend is the only place the colours are defined, so each needs its
    // word. A swatch on its own is unreadable to a colour-blind operator and
    // silent to a screen reader.
    for (const word of ['unchanged', 'changed', 'skipped', 'failed']) {
      expect(html).toContain(`>${word}`)
    }
    // And the swatches themselves are hidden, or the row reads as four
    // contentless spans before each word.
    expect(html.split('<span aria-hidden="true" class="h-1 w-5').length - 1).toBe(4)
  })

  // §1: `marks` is [] while the query is in flight and again when it has
  // failed. Testing emptiness first told an operator their fleet had never
  // converged when the console had simply not been answered.
  describe('the three bare-rail states', () => {
    const pending = renderToStaticMarkup(<ConvergeTimeline marks={[]} now={NOW} isPending />)
    const failed = renderToStaticMarkup(<ConvergeTimeline marks={[]} now={NOW} isError />)
    const empty = draw([])

    it('reads differently in each', () => {
      expect(pending).toContain('loading converge activity')
      expect(failed).toContain('the controlplane did not answer')
      expect(empty).toContain('waiting for converge activity')

      // Distinct, and never co-occurring: three readings of the same bare
      // rails is the collapse this guards.
      expect(new Set([pending, failed, empty]).size).toBe(3)
      expect(pending).not.toContain('waiting for converge activity')
      expect(pending).not.toContain('did not answer')
      expect(failed).not.toContain('waiting for converge activity')
      expect(failed).not.toContain('loading converge activity')
      expect(empty).not.toContain('did not answer')
      expect(empty).not.toContain('loading converge activity')
    })

    it('keeps one shape across all three, so nothing moves when the fetch lands', () => {
      // A panel that changes height between loading, failing and waiting puts a
      // click aimed at a lane somewhere else the instant the query resolves.
      const rails = (html: string) => html.split('bg-border"').length - 1
      expect(rails(pending)).toBe(rails(empty))
      expect(rails(failed)).toBe(rails(empty))
    })

    it('announces only the pending state, and marks the container busy', () => {
      expect(pending).toContain('aria-busy="true"')
      expect(pending).toContain('role="status"')

      // An error and an empty panel are content a reader navigates to. As live
      // regions they would interrupt whatever else is being read on every
      // failed poll.
      expect(failed).not.toContain('role="status"')
      expect(failed).not.toContain('aria-busy')
      expect(empty).not.toContain('role="status"')
      expect(empty).not.toContain('aria-busy')
    })

    it('prefers pending over error, and error over empty', () => {
      const both = renderToStaticMarkup(<ConvergeTimeline marks={[]} now={NOW} isPending isError />)
      expect(both).toContain('loading converge activity')
      expect(both).not.toContain('did not answer')

      // An error with data already in hand still says so: a stale lane drawn
      // under a silent failure is the reading that gets someone hurt.
      const withData = renderToStaticMarkup(
        <ConvergeTimeline marks={converges(3, 30)} now={NOW} isError />,
      )
      expect(withData).toContain('did not answer')
      expect(glyphs(withData)).toBe(0)
    })
  })

  describe('marks this console cannot read', () => {
    it('drops an unparseable timestamp without taking the lane with it', () => {
      const html = draw([
        { id: 'a', agent: 'web-01', time: 'not-a-date', changed: 0, failed: 0, unchanged: 1 },
        ...converges(2, 30),
      ])

      // One bad timestamp used to sort above every good one - the read-out
      // compared ISO strings - so the lane's last converge read "unknown".
      expect(html).toContain('web-01')
      expect(html).not.toContain('last converge unknown')
      expect(glyphs(html)).toBe(2)
    })

    it('reads the same instant whether the agent sent Z or an offset', () => {
      const utc = draw([
        {
          id: 'a',
          agent: 'web-01',
          time: '2026-09-07T11:30:00Z',
          changed: 0,
          failed: 0,
          unchanged: 1,
        },
        {
          id: 'b',
          agent: 'web-01',
          time: '2026-09-07T11:00:00Z',
          changed: 0,
          failed: 0,
          unchanged: 1,
        },
      ])
      const offset = draw([
        {
          id: 'a',
          agent: 'web-01',
          time: '2026-09-07T13:30:00+02:00',
          changed: 0,
          failed: 0,
          unchanged: 1,
        },
        {
          id: 'b',
          agent: 'web-01',
          time: '2026-09-07T11:00:00Z',
          changed: 0,
          failed: 0,
          unchanged: 1,
        },
      ])

      // The read-out's "last converge" is the only place this shows. Asserted
      // as agreement between the two rather than against a phrase, because
      // `relativeTime` reads the wall clock rather than this component's
      // injected `now` - see the note in the report; it is not this file's to
      // fix, and pinning "30m ago" here would make the test expire.
      const lastConverge = (html: string) => /last converge ([^.]+)\./.exec(html)?.[1]

      expect(glyphs(utc)).toBe(glyphs(offset))
      expect(lastConverge(utc)).toBeDefined()
      expect(lastConverge(utc)).not.toBe('unknown')
      expect(lastConverge(offset)).toBe(lastConverge(utc))
    })

    it('survives a mark with nothing in it and a mark from a newer agent', () => {
      // A converge that reported no counts at all is a real report from an
      // agent whose state is empty, and an agent one release ahead adds fields
      // this interface has never seen. Neither may blank the panel.
      const forward = {
        id: 'z',
        agent: 'web-01',
        time: new Date(NOW - 10 * MINUTE).toISOString(),
        changed: 0,
        failed: 0,
        unchanged: 0,
        verdicts: { deferred: 3 },
      } as unknown as ConvergeMark
      const html = draw([forward])

      expect(html).toContain('data-mark="unchanged"')
      expect(html).toContain('1 converges in the')
    })

    it('does not blank when every mark is unreadable', () => {
      const html = draw([
        { id: 'a', agent: 'web-01', time: '', changed: 0, failed: 0, unchanged: 1 },
        { id: 'b', agent: 'web-02', time: 'garbage', changed: 0, failed: 0, unchanged: 1 },
      ])

      // No lane can be placed on the axis, so the honest reading is the empty
      // one - rails and legend, not a blank div and not a thrown component.
      expect(html).toContain('waiting for converge activity')
      expect(html).toContain('unchanged')
      expect(glyphs(html)).toBe(0)
    })
  })
})

// The chrome is aria-hidden, so a pointer reader had only colours and a
// truncated hostname. The lane label carries its full name and the track the
// same sentence the sr-only read-out gives.
describe('hover titles', () => {
  it('titles the lane label and the track', () => {
    const html = draw(converges(10, 5, { agent: 'web-01.eu-central-1.prod' }))

    expect(html).toContain('title="web-01.eu-central-1.prod"')
    expect(html).toMatch(/title="web-01\.eu-central-1\.prod: 10 converges in the last/)
  })

  it('gives the synthetic rails of the waiting state nothing to hover', () => {
    expect(draw([])).not.toContain('title=')
  })
})
