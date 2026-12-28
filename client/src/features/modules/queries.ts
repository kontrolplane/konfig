// Query factories for modules. Modules are config data (no polling): the keys
// + `queryOptions` live here so every hook reads from one place.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const moduleKeys = {
  all: ['modules'] as const,
}

export const modulesQuery = () =>
  queryOptions({
    queryKey: moduleKeys.all,
    queryFn: ({ signal }) => api.modules.list({ signal }),
  })
