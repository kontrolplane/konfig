import type { FleetEvent } from '@/lib/api/types'

// EventRow's props and the comparison its memo makes, kept out of the
// component file so the comparison can be tested without a DOM and the
// component file keeps to exporting components.

export interface EventRowProps {
  event: FleetEvent
  onSelect: (event: FleetEvent) => void
  // The clock the table rendered at. Not read by the row: it is how EventRow's
  // memo tells whether this row's relative time ("3m ago") has moved since it
  // last painted. Optional for callers that render a row once and do not care.
  now?: number
}

// Whole minutes between an event and a clock, which is the resolution
// relativeTime renders at. NaN for an unparseable timestamp, compared with
// Object.is so it reads as unchanged rather than as a new value every time.
function minutesAgo(timestamp: string, now: number | undefined): number {
  if (now === undefined) return NaN
  return Math.floor((now - Date.parse(timestamp)) / 60_000)
}

// Rows are memoised, because the table re-renders on every flush of the feed -
// several times a second through a fleet-wide converge - and each row is a
// handful of tooltips, a Date formatted with toLocaleString, and a sentence
// lifted out of a converge report. An event never changes once it has arrived,
// so the only thing that can move a painted row is time: it repaints when its
// event or handler changes, or when the minute its relative time names has
// ticked over. That keeps "3m ago" as current as it was when every row repainted
// on every render, without two hundred of them repainting to say the same thing.
export function sameRow(prev: EventRowProps, next: EventRowProps): boolean {
  return (
    prev.event === next.event &&
    prev.onSelect === next.onSelect &&
    Object.is(
      minutesAgo(prev.event.timestamp, prev.now),
      minutesAgo(next.event.timestamp, next.now),
    )
  )
}
