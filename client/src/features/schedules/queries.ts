// Query factories for schedules.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type { Schedule } from '@/lib/api/types'

export const scheduleKeys = {
  all: ['schedules'] as const,
}

// The sweep checks every 30s (internal/controlplane/schedule.go), so a run due
// at 03:00:00 has fired, and its next_run_at moved on, by 03:00:30 at the
// latest. A few seconds more covers the request itself.
const AFTER_SWEEP = 35_000
const MIN_REFETCH = 15_000
const MAX_REFETCH = 5 * 60_000

// When to read the schedules again: just after the soonest one fires.
//
// The list and detail pages show next_run_at as a countdown, and once that
// instant passes the countdown can only say "due now" - the new next run, and
// the last run it just made, are on the server until something asks. Without a
// refetch the page asked on focus and nothing else, so a schedules page left
// open on a wall screen said "due now" for hours. Timing the refetch to the
// soonest run rather than polling on a fixed beat means a nightly schedule costs
// one request a night rather than one a minute; the bounds keep a */1 schedule
// from becoming a request loop, and keep a page whose soonest run is a week away
// from going a week without noticing a sync that changed it.
//
// false when no schedule will ever fire: there is nothing to count down to.
export function nextScheduleRefetch(
  schedules: Schedule[] | undefined,
  now: number,
): number | false {
  let soonest = Infinity
  for (const schedule of schedules ?? []) {
    if (!schedule.next_run_at) continue
    const at = new Date(schedule.next_run_at).getTime()
    if (Number.isFinite(at) && at < soonest) soonest = at
  }
  if (soonest === Infinity) return false
  return Math.min(MAX_REFETCH, Math.max(MIN_REFETCH, soonest - now + AFTER_SWEEP))
}

export const schedulesQuery = () =>
  queryOptions({
    queryKey: scheduleKeys.all,
    queryFn: ({ signal }) => api.schedules.list({ signal }),
    refetchInterval: (query) => nextScheduleRefetch(query.state.data, Date.now()),
  })
