import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

import { Flow, type FlowStage } from './Flow'

// The strip wraps: four stages with hints do not fit a narrow window, and the
// fleet chains are the longest ones in the console. Where the arrow sits in the
// markup is what decides whether a wrapped line opens with a floating arrow or
// with its first stage, so it is worth pinning rather than rediscovering in a
// screenshot.

const stages: FlowStage[] = [
  { label: 'a host enrols' },
  { label: 'agent', subject: true },
  { label: 'tasks and events' },
]

describe('Flow', () => {
  it('trails each stage with its arrow instead of leading the next one', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    const first = html.indexOf('a host enrols')
    const arrow = html.indexOf('lucide-arrow-right')
    const second = html.indexOf('agent')

    // Between the stage it points from and the one it points at: a leading arrow
    // wraps down with the stage after it and leaves the line it opens indented
    // by an arrow the previous line should have ended with.
    expect(arrow).toBeGreaterThan(first)
    expect(arrow).toBeLessThan(second)
  })

  it('draws one arrow fewer than it has stages', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    // No trailing arrow off the end of the chain: the last stage is where it
    // stops, and an arrow after it points at nothing.
    expect(html.split('lucide-arrow-right').length - 1).toBe(stages.length - 1)
  })

  it('keeps the arrows out of the accessibility tree', () => {
    const html = renderToStaticMarkup(<Flow stages={stages} />)

    // The sequence is carried by the ordered list; the arrows are decoration.
    expect(html).toContain('<ol')
    expect(html.split('aria-hidden="true"').length - 1).toBeGreaterThanOrEqual(stages.length - 1)
  })
})
