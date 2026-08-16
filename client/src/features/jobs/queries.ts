import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const jobKeys = {
  all: ['jobs'] as const,
  list: (page: number) => ['jobs', 'list', page] as const,
  detail: (id: string) => ['jobs', 'detail', id] as const,
}

// Fleet jobs, newest first. Polled while the page is open: a job in flight
// gains returns as agents answer, and a list that only refreshed on navigation
// would show a run as permanently incomplete.
export const jobsQuery = (page = 1) =>
  queryOptions({
    queryKey: jobKeys.list(page),
    queryFn: () => api.jobs.list({ page }),
    refetchInterval: 5_000,
  })

export const jobQuery = (id: string) =>
  queryOptions({
    queryKey: jobKeys.detail(id),
    queryFn: () => api.jobs.get(id),
    refetchInterval: 3_000,
  })
