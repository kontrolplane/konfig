import { describe, expect, it } from 'vitest'
import type { Schedule } from '@/lib/api/types'
import { nextScheduleRefetch } from './queries'

const NOW = Date.parse('2026-12-28T20:00:00Z')
const at = (iso: string) => ({ next_run_at: iso }) as Schedule

// The schedules are read again just after the soonest one fires, so a
// countdown that reaches "due now" is replaced by the next one rather than
// sitting there until the tab is refocused.
describe('nextScheduleRefetch', () => {
  it('lands just after the sweep has fired the soonest schedule', () => {
    const soon = nextScheduleRefetch([at('2026-12-28T20:02:00Z'), at('2026-12-29T03:00:00Z')], NOW)
    expect(soon).toBe(2 * 60_000 + 35_000)
  })

  it('never polls faster than every 15s, even for a run already due', () => {
    expect(nextScheduleRefetch([at('2026-12-28T19:59:00Z')], NOW)).toBe(15_000)
  })

  it('checks back within 5 minutes even when the soonest run is days away', () => {
    expect(nextScheduleRefetch([at('2027-01-03T04:00:00Z')], NOW)).toBe(5 * 60_000)
  })

  it('does not poll when nothing will ever fire, or nothing has loaded', () => {
    expect(nextScheduleRefetch([{} as Schedule], NOW)).toBe(false)
    expect(nextScheduleRefetch([], NOW)).toBe(false)
    expect(nextScheduleRefetch(undefined, NOW)).toBe(false)
  })
})
