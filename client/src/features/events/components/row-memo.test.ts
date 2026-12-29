import { describe, expect, it } from 'vitest'

import type { FleetEvent } from '@/lib/api/types'
import { sameRow } from './row-memo'

// When a painted row of the feed is allowed to skip a render.
//
// The table re-renders on every flush, and the only thing that can move a row
// whose event has not changed is the clock behind its "3m ago". So it must
// repaint exactly when that reading would change, and not otherwise.

const AT = Date.parse('2026-08-26T08:00:00Z')

const ev = (timestamp = '2026-08-26T08:00:00Z'): FleetEvent => ({
  id: 'ev-1',
  category: 'state',
  name: 'result',
  agent_id: 'web-01',
  timestamp,
})

const select = () => {}

describe('whether a row can skip a render', () => {
  it('skips while the event, handler and minute are unchanged', () => {
    const event = ev()

    expect(
      sameRow(
        { event, onSelect: select, now: AT + 5_000 },
        { event, onSelect: select, now: AT + 50_000 },
      ),
    ).toBe(true)
  })

  // "just now" becomes "1m ago" here, and a row that skipped this render would
  // claim the event had only just happened for as long as nothing else moved it.
  it('repaints when its relative time ticks over a minute', () => {
    const event = ev()

    expect(
      sameRow(
        { event, onSelect: select, now: AT + 59_000 },
        { event, onSelect: select, now: AT + 61_000 },
      ),
    ).toBe(false)
  })

  it('repaints for a different event or handler', () => {
    const event = ev()

    expect(
      sameRow({ event, onSelect: select, now: AT }, { event: ev(), onSelect: select, now: AT }),
    ).toBe(false)
    expect(
      sameRow({ event, onSelect: select, now: AT }, { event, onSelect: () => {}, now: AT }),
    ).toBe(false)
  })

  // An unparseable timestamp renders as "unknown" at every clock, so it must
  // not read as a changed row on every render - NaN is not equal to itself.
  it('treats a timestamp that is not one as unchanged', () => {
    const event = ev('not a timestamp')

    expect(
      sameRow({ event, onSelect: select, now: AT }, { event, onSelect: select, now: AT + 600_000 }),
    ).toBe(true)
  })
})
