// Query factories for profiles. Profiles are config data (no polling): the
// keys + `queryOptions` live here so every hook reads from one place.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const profileKeys = {
  all: ['profiles'] as const,
  detail: (id: string) => ['profiles', 'detail', id] as const,
  agents: (id: string) => ['profiles', 'agents', id] as const,
  agentProfiles: (agentId: string) => ['profiles', 'agent', agentId] as const,
}

export const profilesQuery = () =>
  queryOptions({
    queryKey: profileKeys.all,
    queryFn: () => api.profiles.list(),
  })

export const profileQuery = (id: string) =>
  queryOptions({
    queryKey: profileKeys.detail(id),
    queryFn: () => api.profiles.get(id),
  })

// Agents currently matching this profile (impact count on the edit page).
export const profileAgentsQuery = (id: string) =>
  queryOptions({
    queryKey: profileKeys.agents(id),
    queryFn: () => api.profiles.agents(id),
  })

// Profiles currently applying to a given agent (agent overview card).
export const agentProfilesQuery = (agentId: string) =>
  queryOptions({
    queryKey: profileKeys.agentProfiles(agentId),
    queryFn: () => api.agents.profiles(agentId),
  })
