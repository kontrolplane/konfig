// Query factory for agents. Co-locates the query keys with their
// `queryOptions`, so every hook reads from one place and can never key-mismatch.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const agentKeys = {
  all: ['agents'] as const,
  detail: (id: string) => ['agents', 'detail', id] as const,
  tasks: (id: string) => ['agents', 'tasks', id] as const,
  state: (id: string) => ['agents', 'state', id] as const,
  teams: (id: string) => ['agents', 'teams', id] as const,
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

export const agentStateQuery = (id: string) =>
  queryOptions({
    queryKey: agentKeys.state(id),
    queryFn: () => api.agents.state(id),
  })

// Teams this agent is assigned to (single detail agent only).
export const agentTeamsQuery = (id: string) =>
  queryOptions({
    queryKey: agentKeys.teams(id),
    queryFn: () => api.agents.teams(id),
  })
