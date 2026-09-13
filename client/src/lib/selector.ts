import type { Agent, Requirement, Selector } from '@/lib/api/types'

// The operator + value half of a requirement ("equals debian", "exists"), for
// views that already show the fact in a column of its own.
export function requirementPredicate(r: Requirement): string {
  if (r.operator === 'exists') return 'exists'
  if (r.operator === 'in') return `in ${(r.values ?? []).join('|')}`
  return `${r.operator} ${r.value ?? ''}`.trim()
}

// A short human summary of one selector requirement (fact + operator + value(s)).
export function requirementSummary(r: Requirement): string {
  return `${r.fact} ${requirementPredicate(r)}`
}

// A selector's requirements as one line; an empty selector matches all agents.
//
// `?? []` is not defensive padding: the generated type says
// `requirements: Requirement[]`, but a nil slice in Go marshals to `null`, and a
// selector with no requirements - the "matches every agent" case, which is the
// most common one there is - is exactly what arrives that way. Reading `.length`
// off it threw, so the cheapest selector to write was the one that broke the
// page. SelectorCard already carried this guard; these two did not.
export function selectorSummary(selector: Selector): string {
  const reqs = selector.requirements ?? []
  if (reqs.length === 0) return 'all agents'
  const parts = reqs.map(requirementSummary)
  if (parts.length === 1) return parts[0]
  // " and ", not ", ". Requirements are ANDed - pkg/targeting.Matches needs
  // every one of them to hold - and a comma reads as a list of alternatives,
  // which is the opposite. On a selector card deciding which hosts a converge
  // reaches, that is the one word an operator cannot afford to guess at.
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

// Mirrors pkg/targeting.Matches: an agent matches when every requirement holds
// (logical AND), and an empty selector matches every agent. Kept in step with
// that file: the console only ever predicts what the controlplane decides.
export function matchesSelector(selector: Selector, facts: Record<string, string>): boolean {
  // See selectorSummary: an empty selector arrives as null, and `every` on an
  // empty list is already `true`, which is the right answer - every agent
  // matches a selector that asks for nothing.
  return (selector.requirements ?? []).every((r) => requirementHolds(r, facts))
}

function requirementHolds(r: Requirement, facts: Record<string, string>): boolean {
  const present = Object.prototype.hasOwnProperty.call(facts, r.fact)
  const value = facts[r.fact] ?? ''

  switch (r.operator) {
    case 'exists':
      return present
    case 'equals':
      return present && value === r.value
    // Absent counts as not-equal, as it does server-side.
    case 'not_equals':
      return value !== r.value
    case 'matches':
      return present && globMatches(r.value ?? '', value)
    case 'in':
      return present && (r.values ?? []).includes(value)
    default:
      return false
  }
}

// `matches` is a glob, not a regex (pkg/targeting uses Go's path.Match): `*` and
// `?` stop at a `/`, `[...]` is a character class, and `\` escapes the next
// character. Translated to an anchored regular expression.
function globMatches(pattern: string, value: string): boolean {
  let expression = ''

  for (let i = 0; i < pattern.length; i++) {
    const character = pattern[i]
    if (character === '\\' && i + 1 < pattern.length) {
      expression += escapeRegExp(pattern[++i])
    } else if (character === '*') {
      expression += '[^/]*'
    } else if (character === '?') {
      expression += '[^/]'
    } else if (character === '[') {
      const close = pattern.indexOf(']', i + 1)
      if (close === -1) return false // an unterminated class is a bad pattern
      const body = pattern.slice(i + 1, close).replace(/\\/g, '\\\\')
      expression += `[${body.startsWith('^') ? `^${body.slice(1)}` : body}]`
      i = close
    } else {
      expression += escapeRegExp(character)
    }
  }

  try {
    return new RegExp(`^${expression}$`).test(value)
  } catch {
    return false
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// The agents a selector lands on. An agent that has not reported facts yet
// matches only a selector with no requirements, exactly as it would server-side.
export function agentsMatching(selector: Selector, agents: Agent[]): Agent[] {
  return agents.filter((agent) => matchesSelector(selector, agent.facts ?? {}))
}

// A matched set of agents in words: names while they are few enough to be worth
// reading, a count past that.
export function summariseAgents(agents: Agent[]): string {
  if (agents.length <= 2) return agents.map((agent) => agent.name).join(' and ')
  return `${agents.length} agents`
}
