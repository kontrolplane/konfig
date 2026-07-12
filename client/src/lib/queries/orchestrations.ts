// Query factories for orchestrations and their runs.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const orchestrationKeys = {
  all: ['orchestrations'] as const,
  detail: (id: string) => ['orchestrations', 'detail', id] as const,
  runs: ['orchestration-runs'] as const,
  run: (id: string) => ['orchestration-runs', 'detail', id] as const,
}

export const orchestrationsQuery = () =>
  queryOptions({
    queryKey: orchestrationKeys.all,
    queryFn: () => api.orchestrations.list(),
  })

export const orchestrationQuery = (id: string) =>
  queryOptions({
    queryKey: orchestrationKeys.detail(id),
    queryFn: () => api.orchestrations.get(id),
  })

export const orchestrationRunsQuery = () =>
  queryOptions({
    queryKey: orchestrationKeys.runs,
    queryFn: () => api.orchestrations.runs(),
  })

export const orchestrationRunQuery = (id: string) =>
  queryOptions({
    queryKey: orchestrationKeys.run(id),
    queryFn: () => api.orchestrations.getRun(id),
  })
