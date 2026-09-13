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
  // Free text, matched against everything the fleet row displays: name, id,
  // hostname and ip.
  query: string
  status: AgentStatusFilter
}

// The haystack is what the reader can see.
//
// It used to be name + id only, while the card renders `facts.ip` right beside
// the name and the overview leads with `facts.hostname` - so pasting the address
// out of an alert, which is the one string an operator reliably has in hand
// during an incident, answered "no agents match your filters" about a host
// whose row was displaying that exact address.
function haystack(agent: Agent): string {
  const facts = agent.facts ?? {}
  return `${agent.name} ${agent.id} ${facts.hostname ?? ''} ${facts.ip ?? ''}`.toLowerCase()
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
  if (query && !haystack(agent).includes(query)) return false

  return true
}

// How urgently a host wants looking at, lowest number first.
//
// The fleet list had no order at all: `SELECT … FROM agents` carries no ORDER BY,
// so the rows arrived in whatever order the database felt like and could
// genuinely reshuffle between two of the list's ten-second polls - a cursor
// hovering one card found a different host under it a moment later. At a hundred
// hosts that is annoying; at a thousand, with the one unreachable machine
// sitting at row 700, it is the difference between a fleet list and a wall of
// cards.
//
// Unhealthy first, because the reason to open this page is to find the hosts
// that are wrong, and a page that has to be paged through is a page whose first
// page had better hold them. `unreachable` outranks `offline`: a host that
// stopped answering is a surprise, a host that said goodbye is usually a
// decision somebody made.
function urgency(agent: Agent, notApplied: number): number {
  if (agent.status === 'unreachable') return 0
  if (agent.status === 'offline') return 1
  if (notApplied > 0) return 2
  return 3
}

// compareAgents orders the fleet: the hosts that need attention lead, and
// everything else is alphabetical so the order is stable across polls and two
// operators looking at the same filter see the same page.
//
// `notApplied` is read from the converge summaries the list already has; a host
// with no summary scores zero, which is right here - a silent host is caught by
// its status, and guessing drift from an absent summary would sort a whole
// quiet fleet to the top.
export function compareAgents(
  a: Agent,
  b: Agent,
  notApplied: (agent: Agent) => number = () => 0,
): number {
  const rank = urgency(a, notApplied(a)) - urgency(b, notApplied(b))
  if (rank !== 0) return rank
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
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

function isStatus(value: string | undefined): value is AgentStatusFilter {
  return (
    value === 'online' ||
    value === 'offline' ||
    value === 'unreachable' ||
    value === NOT_REPORTING ||
    value === BEHIND_CONFIG
  )
}
