// Query factory for organisation members. The org is small enough to fetch the
// whole membership and filter client-side (matching the agents list pattern).

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const organisationKeys = {
  members: ['organisation', 'members'] as const,
  agentToken: ['organisation', 'agent-token'] as const,
}

// How many members one read brings back. Exported because the view has to say
// so when the list is truncated: the page cannot claim a headcount it only has
// the first slice of.
export const MEMBER_PAGE_LIMIT = 100

// The Page envelope is kept rather than thrown away with `.then((r) => r.items)`.
// The members section used to take its headcount from `items.length` - the size
// of the page, not of the organisation - so an org of 250 people was announced
// as "100 people in your organisation", and the search box silently filtered
// only the fetched slice.
export const membersQuery = () =>
  queryOptions({
    queryKey: organisationKeys.members,
    queryFn: () => api.organisation.members({ page: 1, limit: MEMBER_PAGE_LIMIT }),
  })

// The enrolment token an agent sets as AGENT_TOKEN to join this organisation.
export const agentTokenQuery = () =>
  queryOptions({
    queryKey: organisationKeys.agentToken,
    queryFn: () => api.organisation.agentToken().then((r) => r.agent_token),
  })
