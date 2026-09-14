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

// The status filters offered, which are the three statuses plus one compound.
//
// "not reporting" is offline and unreachable together, because that is the
// question an operator actually asks: the difference between a host that said
// goodbye and one that stopped answering matters when you get to it, not when
// you are counting what is wrong. The dashboard headline counts exactly this
// set, and a tile that counts something and then links to a list showing
// everything makes the reader do the filtering again by hand.
export type AgentStatusFilter = AgentStatus | 'not reporting' | 'behind config' | 'all'

export const NOT_REPORTING: AgentStatusFilter = 'not reporting'

// Hosts still running an older commit than the one the source has synced.
//
// Not a status - it says nothing about whether the host is answering - but it
// belongs in the same control because it answers the same shape of question:
// which agents do I need to go and look at. A host that has reported no commit
// is neither behind nor current and is excluded from both, the rule the agent
// state page already follows: empty means "not known", never "synced".
export const BEHIND_CONFIG: AgentStatusFilter = 'behind config'

export function isBehind(agent: Agent, sourceSha: string | undefined): boolean {
  if (!agent.converged_sha || !sourceSha) return false
  return agent.converged_sha !== sourceSha
}

export interface AgentFilter {
  // Free text, matched against name and id.
  query: string
  status: AgentStatusFilter
}

// matches reports whether an agent satisfies every part of the filter.
//
// sourceSha is only consulted by the drift filter, and is optional so every
// other caller stays a two-argument call: without it "behind config" matches
// nothing, which is the honest answer when the commit to compare against is
// unknown rather than a list of everything.
export function matches(agent: Agent, filter: AgentFilter, sourceSha?: string): boolean {
  if (filter.status === NOT_REPORTING) {
    if (agent.status === 'online') return false
  } else if (filter.status === BEHIND_CONFIG) {
    if (!isBehind(agent, sourceSha)) return false
  } else if (filter.status !== 'all' && agent.status !== filter.status) return false

  const query = filter.query.trim().toLowerCase()
  if (query) {
    // Each field on its own, not one string. This was
    // `\`${agent.name} ${agent.id}\`.toLowerCase().includes(query)`, and the
    // space it joined on was matchable: a host named `web-01` with id
    // `a7f3...` matched the query `01 a7`, which is in neither of its fields.
    // A filter that quietly selects a machine the operator did not describe is
    // how the wrong box gets a command, and it is worse than one that misses -
    // a miss is visible, a phantom match is not. Rejected the alternative of
    // joining on a character no query can contain (`\u0000`): it works, and it
    // leaves the next reader believing this is a single-field search.
    const name = agent.name.toLowerCase()
    const id = agent.id.toLowerCase()
    if (!name.includes(query) && !id.includes(query)) return false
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
    // Read through a typeof check, not just `?? ''`. A repeated parameter -
    // `?q=web&q=db`, which a hand-edited or double-submitted url produces -
    // arrives as an array, and `[].trim` is not a function: the fleet page threw
    // during render and the router's boundary turned the whole fleet into a
    // blank screen. agentsRoute's validateSearch drops a non-string q today, so
    // this is the second half of one guard rather than the only one; it is here
    // because the failure is total, the cost is a typeof, and the two are in
    // different files owned by different people.
    //
    // Trimmed here and not only in `matches`, which is where it used to be.
    // `?q=%20` matched every agent (matches trims before comparing) while the
    // page's `hasFilter` check - `filter.query !== ''` - read it as an active
    // filter, so the fleet list said "400 of 400 shown" under a clear-filters
    // link that appeared to do nothing. Trimming on the way in makes one
    // answer to "is anything being filtered" rather than two that disagree.
    // The matched set does not change: a whitespace query already matched
    // everything.
    query: typeof search.q === 'string' ? search.q.trim() : '',
    status: isStatus(search.status) ? search.status : 'all',
  }
}

function isStatus(value: string | undefined): value is AgentStatusFilter {
  return (
    value === 'online' ||
    value === 'offline' ||
    value === 'unreachable' ||
    value === NOT_REPORTING ||
    value === BEHIND_CONFIG
  )
}
