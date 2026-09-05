// Query factories for values. Values are config data (no polling): the keys +
// `queryOptions` live here so every hook reads from one place.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const valueKeys = {
  all: ['values'] as const,
}

export const valuesQuery = () =>
  queryOptions({
    queryKey: valueKeys.all,
    queryFn: () => api.values.list(),
  })
