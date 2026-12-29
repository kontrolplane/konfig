// Query factory for the patch page's two reads.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const patchKeys = {
  vulnerabilities: (id?: string) => ['vulnerabilities', id ?? ''] as const,
  inventory: (agentId: string) => ['agents', 'inventory', agentId] as const,
}

// Advisory matching goes out to an external service and is cached there for a
// day, so this polls far more slowly than the fleet reads beside it: refetching
// every ten seconds would be a page that hammers somebody else's free service to
// re-render the same answer.
export const vulnerabilitiesQuery = (id?: string) =>
  queryOptions({
    queryKey: patchKeys.vulnerabilities(id),
    queryFn: ({ signal }) => api.vulnerabilities.list(id ? { id } : {}, { signal }),
    staleTime: 5 * 60_000,
  })

export const agentInventoryQuery = (agentId: string) =>
  queryOptions({
    queryKey: patchKeys.inventory(agentId),
    queryFn: ({ signal }) => api.agents.inventory(agentId, { signal }),
    staleTime: 60_000,
  })
