// Query factories for schedules.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const scheduleKeys = {
  all: ['schedules'] as const,
  detail: (id: string) => ['schedules', 'detail', id] as const,
}

export const schedulesQuery = () =>
  queryOptions({
    queryKey: scheduleKeys.all,
    queryFn: () => api.schedules.list(),
  })

export const scheduleQuery = (id: string) =>
  queryOptions({
    queryKey: scheduleKeys.detail(id),
    queryFn: () => api.schedules.get(id),
  })
