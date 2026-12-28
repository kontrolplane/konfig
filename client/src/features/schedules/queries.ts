// Query factories for schedules.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const scheduleKeys = {
  all: ['schedules'] as const,
}

export const schedulesQuery = () =>
  queryOptions({
    queryKey: scheduleKeys.all,
    queryFn: ({ signal }) => api.schedules.list({ signal }),
  })
