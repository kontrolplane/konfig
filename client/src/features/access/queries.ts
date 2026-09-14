// Query factory for organisation members. The org is small enough to fetch the
// whole membership and filter client-side (matching the agents list pattern).

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const organisationKeys = {
  members: ['organisation', 'members'] as const,
  agentToken: ['organisation', 'agent-token'] as const,
}

export const membersQuery = () =>
  queryOptions({
    queryKey: organisationKeys.members,
    queryFn: () => api.organisation.members({ page: 1, limit: 100 }).then((r) => r.items),
  })

// The enrolment token an agent sets as AGENT_TOKEN to join this organisation.
export const agentTokenQuery = () =>
  queryOptions({
    queryKey: organisationKeys.agentToken,
    queryFn: () => api.organisation.agentToken().then((r) => r.agent_token),
  })
