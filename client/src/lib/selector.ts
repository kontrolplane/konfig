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
  return reqs.map(requirementSummary).join(', ')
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
  // A requirement's expected value is `string` server-side, not an optional, and
  // `pkg/types.Requirement` tags it `json:"value,omitempty"` - so a requirement
  // written against an empty value (`env == ""`, `env != ""`) marshals with the
  // field *absent* and reaches the console as undefined. Comparing the fact
  // against undefined then answered the opposite of what the controlplane
  // answers: `equals` could never hold, so the console predicted no agents for an
  // operation that lands on every agent whose fact is empty; and `not_equals`
  // always held, so it listed agents the controlplane excludes. Normalising to Go's
  // zero value is what makes the mirror a mirror. `matches` already did this.
  const expected = r.value ?? ''

  switch (r.operator) {
    case 'exists':
      return present
    case 'equals':
      return present && value === expected
    // Absent counts as not-equal, as it does server-side.
    case 'not_equals':
      return value !== expected
    case 'matches':
      return present && globMatches(expected, value)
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
  const compiled = compiledGlob(pattern)
  return compiled !== null && compiled.test(value)
}

// Translated patterns, keyed by the glob. agentsMatching runs one selector over
// the whole fleet, and the profiles list runs every profile's selector over it,
// so without this a `matches` requirement re-walked and re-compiled the same
// pattern once per agent per render - profiles x fleet RegExp constructions on a
// page that polls. The translation is a pure function of the pattern, and a
// RegExp without the `g` flag keeps no state between `test` calls, so one
// instance per pattern is safe to share. `null` is cached too: a malformed glob
// stays malformed.
//
// Bounded because the patterns come from git-managed selectors rather than from
// a fixed set; a cap that clears wholesale is enough for a working set that is
// a few dozen patterns in practice and never has to be exact.
const GLOB_CACHE_LIMIT = 512
const globCache = new Map<string, RegExp | null>()

function compiledGlob(pattern: string): RegExp | null {
  const hit = globCache.get(pattern)
  if (hit !== undefined) return hit
  if (globCache.size >= GLOB_CACHE_LIMIT) globCache.clear()
  const compiled = compileGlob(pattern)
  globCache.set(pattern, compiled)
  return compiled
}

function compileGlob(pattern: string): RegExp | null {
  let expression = ''

  for (let i = 0; i < pattern.length; i++) {
    const character = pattern[i]
    if (character === '\\') {
      // A trailing `\` with nothing to escape is ErrBadPattern in path.Match, and
      // an error there is not a match. This used to fall through to the literal
      // branch and match a value ending in a backslash, which the controlplane
      // would not have matched.
      if (i + 1 >= pattern.length) return null
      expression += escapeRegExp(pattern[++i])
    } else if (character === '*') {
      expression += '[^/]*'
    } else if (character === '?') {
      expression += '[^/]'
    } else if (character === '[') {
      const translated = translateClass(pattern, i)
      if (!translated) return null // an unterminated class is a bad pattern
      expression += translated.expression
      i = translated.end
    } else {
      expression += escapeRegExp(character)
    }
  }

  try {
    return new RegExp(`^${expression}$`)
  } catch {
    return null
  }
}

// One `[...]` class, translated to a JS character class, or undefined if
// path.Match would call the pattern malformed - in which case Matches answers
// false server-side, because an error there is not a match.
//
// It is walked element by element rather than sliced out, because a slice got
// three things wrong. `indexOf(']')` stopped at an *escaped* `]`, so `[a\]b]` - a
// class of three characters - was read as the class `[a\]` plus the literal text
// `b]`, matching two-character values instead of one. Blanket-doubling the
// backslashes in the body to make them literal then destroyed the escape that
// made the `]` part of the class in the first place. And a JS character class is
// forgiving where Go's is not: `[-a]`, `[a-]` and `[^]` are all ErrBadPattern in
// path.Match and matched nothing, while the regexp they translated to matched
// happily - the console showing agents in a matched set that the controlplane
// would never send the operation to.
function translateClass(
  pattern: string,
  start: number,
): { expression: string; end: number } | undefined {
  let index = start + 1
  const negated = pattern[index] === '^'
  if (negated) index++

  let body = ''
  // A `]` in the first position closes nothing: path.Match reads it as an
  // element, and getEsc then rejects it.
  let first = true

  for (;;) {
    if (index >= pattern.length) return undefined // never closed
    if (pattern[index] === ']' && !first) {
      return { expression: `[${negated ? '^' : ''}${body}]`, end: index }
    }

    const lo = classElement(pattern, index)
    if (!lo) return undefined
    index = lo.end
    body += escapeClassCharacter(lo.character)

    // A range, which both grammars have. The hi half goes through the same
    // reader, so `[a-]` is rejected rather than read as a literal dash.
    if (pattern[index] === '-') {
      const hi = classElement(pattern, index + 1)
      if (!hi) return undefined
      index = hi.end
      body += `-${escapeClassCharacter(hi.character)}`
    }

    first = false
  }
}

// One element of a character class, as Go's getEsc reads it: `\` escapes the
// next character, and a bare `-` or `]` in this position is ErrBadPattern rather
// than a literal.
function classElement(
  pattern: string,
  index: number,
): { character: string; end: number } | undefined {
  if (index >= pattern.length) return undefined
  let character = pattern[index]
  if (character === '-' || character === ']') return undefined
  if (character === '\\') {
    index++
    if (index >= pattern.length) return undefined
    character = pattern[index]
  }
  return { character, end: index + 1 }
}

// Escapes what is special inside a JS character class but not inside
// path.Match's. A `-` that got here came through an escape, so it is a literal.
function escapeClassCharacter(character: string): string {
  return /[\\\]^-]/.test(character) ? `\\${character}` : character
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
