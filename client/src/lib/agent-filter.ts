import type { Agent, AgentStatus } from '@/lib/api/types'

// Filtering the agents list, with the URL as the state.
//
// The filter used to live in useState, so no view was linkable: the dashboard's
// own "12 of 1000 agents failed to converge" led to a bare /agents and left you
// scrolling a thousand rows to find twelve. Every change navigates instead, so
// the back button walks the filters an operator tried and a link carries what
// they were looking at.
//
// The parsing lives here rather than in the page so it can be tested without
// rendering, and so the query string stays one grammar rather than one per
// caller.

export interface AgentFilter {
  // Free text, matched against name and id.
  query: string
  status: AgentStatus | 'all'
}

// matches reports whether an agent satisfies every part of the filter.
export function matches(agent: Agent, filter: AgentFilter): boolean {
  if (filter.status !== 'all' && agent.status !== filter.status) return false

  const query = filter.query.trim().toLowerCase()
  if (query) {
    const haystack = `${agent.name} ${agent.id}`.toLowerCase()
    if (!haystack.includes(query)) return false
  }

  return true
}

// The URL is the state, so a saved view is just a bookmark.
export function toSearchParams(filter: AgentFilter): Record<string, string> {
  const params: Record<string, string> = {}
  if (filter.query.trim()) params.q = filter.query.trim()
  if (filter.status !== 'all') params.status = filter.status
  return params
}

export function fromSearchParams(search: { q?: string; status?: string }): AgentFilter {
  return {
    query: search.q ?? '',
    status: isStatus(search.status) ? search.status : 'all',
  }
}

function isStatus(value: string | undefined): value is AgentStatus {
  return value === 'online' || value === 'offline' || value === 'unreachable'
}
