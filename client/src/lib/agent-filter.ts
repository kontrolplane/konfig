import type { Agent, AgentStatus } from '@/lib/api/types'

// Filtering the fleet by the axis it is actually organised on.
//
// The agents search matched only name and id, so the thing selectors target -
// facts - could not be filtered at all: an operator could not ask the console
// the question they ask konfig every day ("show me role=web in prod"). And the
// filter state lived in useState, so no view was linkable: the dashboard's own
// "12 of 1000 agents failed to converge" led to a bare /agents and left you
// scrolling a thousand rows to find twelve.
//
// The parsing lives here rather than in the page so it can be tested without
// rendering, and so the query string stays one grammar rather than one per
// caller.

export interface AgentFilter {
  // Free text, matched against name and id.
  query: string
  status: AgentStatus | 'all'
  // Fact requirements, ANDed. `role=web`, `env!=prod`, or a bare `datacenter`
  // for "reports this fact at all" - the same three forms `konfig run --fact`
  // takes, deliberately: an operator should not have to learn the console's
  // dialect of a language the CLI already speaks.
  facts: FactFilter[]
}

export interface FactFilter {
  key: string
  operator: 'equals' | 'not_equals' | 'exists'
  value: string
}

// parseFact reads one `key=value`, `key!=value` or bare `key`. Returns
// undefined for something that is neither, so a half-typed chip does not
// silently become an existence test that matches most of the fleet.
export function parseFact(input: string): FactFilter | undefined {
  const trimmed = input.trim()
  if (!trimmed) return undefined

  // != before =, or `role!=web` reads as the fact `role!` equalling `web`.
  const notEquals = trimmed.indexOf('!=')
  if (notEquals > 0) {
    return {
      key: trimmed.slice(0, notEquals).trim(),
      operator: 'not_equals',
      value: trimmed.slice(notEquals + 2).trim(),
    }
  }

  const equals = trimmed.indexOf('=')
  if (equals > 0) {
    return {
      key: trimmed.slice(0, equals).trim(),
      operator: 'equals',
      value: trimmed.slice(equals + 1).trim(),
    }
  }
  if (equals === 0) return undefined

  // A bare key is an existence test, but only when it is a single word: a
  // mistyped operator must not widen the view instead of narrowing it.
  if (/\s/.test(trimmed)) return undefined
  return { key: trimmed, operator: 'exists', value: '' }
}

// matches reports whether an agent satisfies every part of the filter.
export function matches(agent: Agent, filter: AgentFilter): boolean {
  if (filter.status !== 'all' && agent.status !== filter.status) return false

  const query = filter.query.trim().toLowerCase()
  if (query) {
    const haystack = `${agent.name} ${agent.id}`.toLowerCase()
    if (!haystack.includes(query)) return false
  }

  return filter.facts.every((fact) => {
    const value = agent.facts?.[fact.key]
    switch (fact.operator) {
      case 'exists':
        return value !== undefined
      case 'not_equals':
        // An absent fact satisfies not_equals, matching pkg/targeting: a host
        // that does not report `env` is not in `env=prod`.
        return value !== fact.value
      default:
        return value === fact.value
    }
  })
}

// The URL is the state. Serialised as repeated `fact=` parameters so a link
// carries every chip, and so a saved view is just a bookmark.
export function toSearchParams(filter: AgentFilter): Record<string, string | string[]> {
  const params: Record<string, string | string[]> = {}
  if (filter.query.trim()) params.q = filter.query.trim()
  if (filter.status !== 'all') params.status = filter.status
  if (filter.facts.length > 0) {
    params.fact = filter.facts.map((fact) =>
      fact.operator === 'exists'
        ? fact.key
        : `${fact.key}${fact.operator === 'not_equals' ? '!=' : '='}${fact.value}`,
    )
  }
  return params
}

export function fromSearchParams(search: {
  q?: string
  status?: string
  fact?: string | string[]
}): AgentFilter {
  const raw =
    search.fact === undefined ? [] : Array.isArray(search.fact) ? search.fact : [search.fact]

  return {
    query: search.q ?? '',
    status: isStatus(search.status) ? search.status : 'all',
    facts: raw.map(parseFact).filter((fact): fact is FactFilter => fact !== undefined),
  }
}

function isStatus(value: string | undefined): value is AgentStatus {
  return value === 'online' || value === 'offline' || value === 'unreachable'
}

// factLabel renders a chip back into the syntax it was typed in, so what the
// operator sees is what a link carries.
export function factLabel(fact: FactFilter): string {
  if (fact.operator === 'exists') return fact.key
  return `${fact.key}${fact.operator === 'not_equals' ? '!=' : '='}${fact.value}`
}
