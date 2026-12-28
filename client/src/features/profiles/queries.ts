// Query factories for profiles. Profiles are config data (no polling): the
// keys + `queryOptions` live here so every hook reads from one place.

import { queryOptions } from '@tanstack/react-query'
import { api } from '@/lib/api'

export const profileKeys = {
  all: ['profiles'] as const,
  agentProfiles: (agentId: string) => ['profiles', 'agent', agentId] as const,
}

// The whole list. Read by the profiles page, the profile detail page (which
// finds its one profile in here rather than opening a second request), the
// dashboard and the files page's "what references this artifact" lookup - all on
// this one key, so they share a single cache entry.
//
// No `placeholderData: (previous) => previous`, deliberately, and the same
// reasoning as features/agents/queries.ts: the standard asks for it wherever a
// user-driven filter is part of the key, so a list does not flash a skeleton on
// every keystroke - but the profiles page filters this array in the browser (the
// controlplane offers no query parameters), so the key never changes as the
// operator types and there is no key switch to bridge. Adding it here would be a
// no-op that reads like a guarantee the next filter to arrive would not actually
// get: a filter moved server-side has to add both the key segment and this
// option together.
export const profilesQuery = () =>
  queryOptions({
    queryKey: profileKeys.all,
    queryFn: ({ signal }) => api.profiles.list({ signal }),
  })

// Profiles currently applying to a given agent (agent overview card).
export const agentProfilesQuery = (agentId: string) =>
  queryOptions({
    queryKey: profileKeys.agentProfiles(agentId),
    queryFn: ({ signal }) => api.agents.profiles(agentId, { signal }),
  })
