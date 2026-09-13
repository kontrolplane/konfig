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
    queryFn: () => api.modules.list(),
    // Modules change only when the controlplane syncs the git source, so the
    // default staleTime of 0 meant every list -> detail navigation and every
    // window refocus refired the whole list (and the detail pages read one
    // record out of it). The sync mutation invalidates the key when one lands.
    staleTime: 60_000,
  })
