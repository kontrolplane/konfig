// Query factories for orchestrations and their runs.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const orchestrationKeys = {
  all: ['orchestrations'] as const,
  runs: ['orchestration-runs'] as const,
  run: (id: string) => ['orchestration-runs', 'detail', id] as const,
}

// The definitions, which come out of the git source and change only when a sync
// lands. Without a staleTime every mount and every window focus refetched them,
// so the one thing in this feature that is effectively static was the one thing
// being polled hardest - while the runs below, which genuinely move on their
// own, refetched never. A minute is far shorter than the sync interval and long
// enough that tabbing back to the console does not re-fetch every definition.
export const orchestrationsQuery = () =>
  queryOptions({
    queryKey: orchestrationKeys.all,
    queryFn: () => api.orchestrations.list(),
    staleTime: 60_000,
  })

// The run history. The poll lives here rather than at a call site because four
// surfaces read this one cache entry - the runs list, the orchestrations list's
// "last run" column, the dashboard and an orchestration's "recent runs" - and
// only the single-run detail page had ever asked for a refresh. A run in flight
// sat frozen at whatever `n/5 complete` it held on mount, on every one of them.
//
// Conditional, so a fleet whose runs have all settled stops talking to the
// controlplane: there is nothing left to advance, and a history page that keeps
// polling is a request every five seconds for as long as the tab is open.
export const orchestrationRunsQuery = () =>
  queryOptions({
    queryKey: orchestrationKeys.runs,
    queryFn: () => api.orchestrations.runs(),
    refetchInterval: (query) =>
      query.state.data?.some((run) => run.status === 'running') ? 5_000 : false,
  })

// One run, polled while it is running. The interval used to be pinned at the
// detail page's useQuery call instead, which meant the factory - the thing that
// exists so every reader of a run agrees on how it is fetched - did not carry
// the one option that mattered.
export const orchestrationRunQuery = (id: string) =>
  queryOptions({
    queryKey: orchestrationKeys.run(id),
    queryFn: () => api.orchestrations.getRun(id),
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 1_000 : false),
  })
