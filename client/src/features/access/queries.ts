// Query factory for organisation members. The org is small enough to fetch the
// whole membership and filter client-side (matching the agents list pattern).

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const organisationKeys = {
  members: ['organisation', 'members'] as const,
  agentToken: ['organisation', 'agent-token'] as const,
}

// 100 is the controlplane's own ceiling, not a number picked here:
// `handlers.ParsePagination(r, 20, 100)` clamps the limit, so a single request
// cannot see further. An organisation past a hundred people therefore renders a
// truncated list, and the members view's owner-count guard counts owners in
// that page rather than in the org. Both fail in the safe direction - a missing
// owner makes the guard *more* conservative, never less - but the honest fix is
// paging this read, which needs a key that carries the page and is a bigger
// change than this pass.
export const membersQuery = () =>
  queryOptions({
    queryKey: organisationKeys.members,
    queryFn: ({ signal }) =>
      api.organisation.members({ page: 1, limit: 100 }, { signal }).then((r) => r.items),
  })

// The enrolment token an agent sets as AGENT_TOKEN to join this organisation.
//
// Deliberately not gated on the caller being a manager: GET
// /organisation/agent-token is a read route any authenticated member may call
// (pkg/handlers/authorisation_test.go lists it under readRoutes), because
// enrolling a host is not an act of administration. Only rotating it is
// manager-only.
export const agentTokenQuery = () =>
  queryOptions({
    queryKey: organisationKeys.agentToken,
    queryFn: ({ signal }) => api.organisation.agentToken({ signal }).then((r) => r.agent_token),
  })
