// Query factories for teams and their members. The org is small enough to fetch
// the whole team list and filter client-side.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const teamKeys = {
  all: ['teams'] as const,
  members: (teamId: string) => ['teams', 'members', teamId] as const,
  agents: (teamId: string) => ['teams', 'agents', teamId] as const,
}

export const teamsQuery = () =>
  queryOptions({
    queryKey: teamKeys.all,
    queryFn: () => api.teams.list({ page: 1, limit: 100 }).then((r) => r.items),
  })

// Members of a single team; only fetched when a team row is expanded.
export const teamMembersQuery = (teamId: string, enabled: boolean) =>
  queryOptions({
    queryKey: teamKeys.members(teamId),
    queryFn: () => api.teams.members(teamId),
    enabled,
  })

// Agents attached to a single team; only fetched when a team row is expanded.
export const teamAgentsQuery = (teamId: string, enabled: boolean) =>
  queryOptions({
    queryKey: teamKeys.agents(teamId),
    queryFn: () => api.teams.agents(teamId),
    enabled,
  })
