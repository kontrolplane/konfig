// Query factory for agents. Co-locates the query keys with their
// `queryOptions`, so every hook reads from one place and can never key-mismatch.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const agentKeys = {
  all: ['agents'] as const,
  detail: (id: string) => ['agents', 'detail', id] as const,
  tasks: (id: string) => ['agents', 'tasks', id] as const,
  state: (id: string) => ['agents', 'state', id] as const,
}

// The whole fleet. Polls so status flips (online/offline/unreachable) surface
// without a reload; dashboard and list share this key.
export const agentsQuery = () =>
  queryOptions({
    queryKey: agentKeys.all,
    queryFn: () => api.agents.list(),
    refetchInterval: 10_000,
  })

// Latest converge (state) task per agent. Polls so the dashboard's convergence
// roll-up tracks converges as they complete.
export const latestStateTasksQuery = () =>
  queryOptions({
    queryKey: [...agentKeys.all, 'latest-state'] as const,
    queryFn: () => api.agents.latestStateTasks(),
    refetchInterval: 10_000,
  })

// Per-agent applied/not-applied resource counts, for the fleet list and the
// agent overview.
export const convergeSummaryQuery = () =>
  queryOptions({
    queryKey: [...agentKeys.all, 'converge-summary'] as const,
    queryFn: () => api.agents.convergeSummary(),
    refetchInterval: 10_000,
  })

export const agentDetailQuery = (id: string) =>
  queryOptions({
    queryKey: agentKeys.detail(id),
    queryFn: () => api.agents.get(id),
    refetchInterval: 10_000,
  })

// Task history, newest first. Polls fast so a just-dispatched apply's tasks
// move through pending → running → completed while the tab is open.
export const agentTasksQuery = (id: string) =>
  queryOptions({
    queryKey: agentKeys.tasks(id),
    queryFn: () => api.agents.tasks(id),
    refetchInterval: 5_000,
  })

// The desired state this agent converges to, with the last converge's outcome
// per resource. Polls like its siblings: the state tab's comment already told
// the reader "the state query polls while the tab is open" and memoised the
// tokeniser on that promise, but nothing here set an interval or a staleTime -
// so a converge completing in the tasks tab left the outcome badges and
// `converged_at` frozen until someone hit the header's refresh. That is the
// wrong default for the one page whose whole job is saying whether the host has
// caught up. 10s, matching agentDetailQuery, since a converge is not a
// sub-second event.
export const agentStateQuery = (id: string) =>
  queryOptions({
    queryKey: agentKeys.state(id),
    queryFn: () => api.agents.state(id),
    refetchInterval: 10_000,
  })

// A single task, polled until it stops moving.
//
// The dry-run dialogs each typed `['tasks', 'detail', id]` inline with their own
// refetch rule, which is the one key in this feature living outside the factory:
// nothing stopped the two from drifting apart, and neither could be invalidated
// by name from anywhere else. `enabled` keys off the id, so a dialog that has
// not dispatched yet - or one that has been closed - simply passes undefined and
// the poll stops.
export const taskKeys = {
  all: ['tasks'] as const,
  detail: (id: string | undefined) => ['tasks', 'detail', id ?? ''] as const,
}

export const taskDetailQuery = (id: string | undefined) =>
  queryOptions({
    queryKey: taskKeys.detail(id),
    queryFn: () => api.tasks.get(id ?? ''),
    enabled: Boolean(id),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'completed' || status === 'failed' ? false : 1500
    },
  })
