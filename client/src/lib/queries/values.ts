// Query factories for values. Values are config data (no polling): the keys +
// `queryOptions` live here so every hook reads from one place.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const valueKeys = {
  all: ['values'] as const,
  detail: (id: string) => ['values', 'detail', id] as const,
  agents: (id: string) => ['values', 'agents', id] as const,
}

export const valuesQuery = () =>
  queryOptions({
    queryKey: valueKeys.all,
    queryFn: () => api.values.list(),
  })

export const valueQuery = (id: string) =>
  queryOptions({
    queryKey: valueKeys.detail(id),
    queryFn: () => api.values.get(id),
  })

// Agents currently matching this value's selector (impact list on the edit page).
export const valueAgentsQuery = (id: string) =>
  queryOptions({
    queryKey: valueKeys.agents(id),
    queryFn: () => api.values.agents(id),
  })
