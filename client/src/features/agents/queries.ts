// Query factory for agents. Co-locates the query keys with their
// `queryOptions`, so every hook reads from one place and can never key-mismatch.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const agentKeys = {
  all: ['agents'] as const,
  detail: (id: string) => ['agents', 'detail', id] as const,
  tasks: (id: string) => ['agents', 'tasks', id] as const,
  state: (id: string) => ['agents', 'state', id] as const,
  // The two fleet-wide roll-ups. Added rather than left inline: both keys were
  // spelled `[...agentKeys.all, 'latest-state']` at the queryOptions below and
  // again in every test that seeds them, which is the shape
  // `features/query-keys.test.ts` exists to stop - a key that is re-typed is a
  // key that can be mistyped, and a mistyped one compiles, renders, and simply
  // stops being refreshed by `invalidateQueries({ queryKey: agentKeys.all })`.
  // Same arrays as before, so no cache entry moves and no existing call site
  // has to change.
  latestState: () => ['agents', 'latest-state'] as const,
  summary: () => ['agents', 'converge-summary'] as const,
}

// The whole fleet. Polls so status flips (online/offline/unreachable) surface
// without a reload; dashboard and list share this key.
//
// No `placeholderData: (previous) => previous`, deliberately. The standard asks
// for it wherever a user-driven filter is part of the key, so the list does not
// flash a skeleton on every keystroke - but the fleet list filters this array in
// the browser (the controlplane offers no query parameters and the fleet is
// small enough), so the key never changes as the operator types and there is no
// key switch to bridge. Adding it here would be a no-op that reads like a
// guarantee the next filter to arrive would not actually get: a filter moved
// server-side has to add both the key segment and this option together.
export const agentsQuery = () =>
  queryOptions({
    queryKey: agentKeys.all,
    queryFn: ({ signal }) => api.agents.list({ signal }),
    refetchInterval: 10_000,
  })

// Latest converge (state) task per agent. Polls so the dashboard's convergence
// roll-up tracks converges as they complete.
export const latestStateTasksQuery = () =>
  queryOptions({
    queryKey: agentKeys.latestState(),
    queryFn: ({ signal }) => api.agents.latestStateTasks({ signal }),
    refetchInterval: 10_000,
  })

// Per-agent applied/not-applied resource counts, for the fleet list and the
// agent overview.
export const convergeSummaryQuery = () =>
  queryOptions({
    queryKey: agentKeys.summary(),
    queryFn: ({ signal }) => api.agents.convergeSummary({ signal }),
    refetchInterval: 10_000,
  })

export const agentDetailQuery = (id: string) =>
  queryOptions({
    queryKey: agentKeys.detail(id),
    queryFn: ({ signal }) => api.agents.get(id, { signal }),
    refetchInterval: 10_000,
  })

// Task history, newest first. Polls fast so a just-dispatched apply's tasks
// move through pending → running → completed while the tab is open.
export const agentTasksQuery = (id: string) =>
  queryOptions({
    queryKey: agentKeys.tasks(id),
    queryFn: ({ signal }) => api.agents.tasks(id, {}, { signal }),
    refetchInterval: 5_000,
  })

export const agentStateQuery = (id: string) =>
  queryOptions({
    queryKey: agentKeys.state(id),
    queryFn: ({ signal }) => api.agents.state(id, { signal }),
  })
