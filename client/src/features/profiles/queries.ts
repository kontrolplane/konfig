// Query factories for profiles. Profiles are config data (no polling): the
// keys + `queryOptions` live here so every hook reads from one place.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const profileKeys = {
  all: ['profiles'] as const,
  agentProfiles: (agentId: string) => ['profiles', 'agent', agentId] as const,
}

export const profilesQuery = () =>
  queryOptions({
    queryKey: profileKeys.all,
    queryFn: () => api.profiles.list(),
  })

// Profiles currently applying to a given agent (agent overview card).
export const agentProfilesQuery = (agentId: string) =>
  queryOptions({
    queryKey: profileKeys.agentProfiles(agentId),
    queryFn: () => api.agents.profiles(agentId),
  })
