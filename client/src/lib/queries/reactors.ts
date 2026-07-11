// Query factories for reactors. Reactors are config data (no polling): the keys
// + `queryOptions` live here so every hook reads from one place.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const reactorKeys = {
  all: ['reactors'] as const,
  detail: (id: string) => ['reactors', 'detail', id] as const,
}

export const reactorsQuery = () =>
  queryOptions({
    queryKey: reactorKeys.all,
    queryFn: () => api.reactors.list(),
  })

export const reactorQuery = (id: string) =>
  queryOptions({
    queryKey: reactorKeys.detail(id),
    queryFn: () => api.reactors.get(id),
  })
