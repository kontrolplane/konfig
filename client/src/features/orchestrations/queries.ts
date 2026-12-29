// Query factories for orchestrations and their runs.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const orchestrationKeys = {
  all: ['orchestrations'] as const,
  runs: ['orchestration-runs'] as const,
  run: (id: string) => ['orchestration-runs', 'detail', id] as const,
}

export const orchestrationsQuery = () =>
  queryOptions({
    queryKey: orchestrationKeys.all,
    queryFn: ({ signal }) => api.orchestrations.list({ signal }),
  })

// A run in flight is the one object in this feature that changes without
// anybody touching the console, and the run history had no poll at all: a
// `running` badge stayed `running` for as long as the tab was open, so the runs
// list, the orchestrations list's "last run" column and the dashboard's
// automation panel all went on reporting a deploy as in progress long after it
// had failed. That is the reading an operations console must never give.
//
// Both intervals live here rather than at the four call sites (this key is read
// by the runs list, the orchestrations list, an orchestration's recent runs and
// the dashboard) because a poll is a property of the data, not of one page -
// which is where features/agents/queries.ts and features/jobs/queries.ts
// already put theirs. They share one cache entry, so this is one request per
// interval however many of those surfaces are mounted.
//
// Fast only while something is live, and never off: 10s is enough to notice a
// run somebody else has just triggered, and `false` for a settled history would
// mean a new run never appearing at all on a list whose whole subject is runs.
const RUNS_POLL_LIVE = 5_000
const RUNS_POLL_IDLE = 10_000

export const orchestrationRunsQuery = () =>
  queryOptions({
    queryKey: orchestrationKeys.runs,
    queryFn: ({ signal }) => api.orchestrations.runs({ signal }),
    refetchInterval: (query) =>
      query.state.data?.some((run) => run.status === 'running') ? RUNS_POLL_LIVE : RUNS_POLL_IDLE,
  })

export const orchestrationRunQuery = (id: string) =>
  queryOptions({
    queryKey: orchestrationKeys.run(id),
    queryFn: ({ signal }) => api.orchestrations.getRun(id, { signal }),
    // Stops dead when the run settles, which a list of history cannot do: a
    // finished run is immutable, so every further request would answer with the
    // bytes already on screen. The same shape, and the same interval, as a job
    // in flight (features/jobs/queries.ts) - a run's steps dispatch jobs, so the
    // two surfaces move at the same speed.
    //
    // The page it feeds was polling at 1s, which is four to ten times the rest
    // of the console for no reading it gains: a step is a fleet-wide fan-out
    // gated on health, so the fastest thing this page can show is seconds long.
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 3_000 : false),
  })
