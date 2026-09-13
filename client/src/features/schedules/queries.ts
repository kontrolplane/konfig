// Query factories for schedules.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const scheduleKeys = {
  all: ['schedules'] as const,
}

// Refetched on a timer because `last_run_at` is live data and this list is what
// an operator leaves open while waiting for 03:00. On the library defaults it
// only refetched on mount and window focus, so a timetable sat on screen through
// a firing and went on saying the schedule had never run - and the same query
// feeds the automation hub's schedules count.
//
// 30s, because the controlplane sweeps for due schedules on the same interval
// (scheduleCheckInterval): faster is asking about a decision that has not been
// taken yet, slower shows a fire that has already happened as still pending.
export const schedulesQuery = () =>
  queryOptions({
    queryKey: scheduleKeys.all,
    queryFn: () => api.schedules.list(),
    refetchInterval: 30_000,
  })
