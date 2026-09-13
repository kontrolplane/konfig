import type { Agent, Value } from '@/lib/api/types'
import { agentsMatching, matchesSelector } from '@/lib/selector'
import { layerOrder, winsOver } from '@/features/profiles/layering'

// What a value set's data actually holds. A value is not always a literal: the
// controlplane resolves markers at dispatch time, so the console shows the
// marker and says what it is rather than pretending it is the value.
// Mirrors isSecretMarker in cmd/controlplane/main.go.
export type ValueKind = 'literal' | 'sealed' | 'env' | 'file'

export function valueKind(value: string): ValueKind {
  if (value.startsWith('ENC[') && value.endsWith(']')) return 'sealed'
  if (value.startsWith('env://')) return 'env'
  if (value.startsWith('file://')) return 'file'
  return 'literal'
}

export const isMarker = (value: string) => valueKind(value) !== 'literal'

// The agents a value set lands on; see layerOrder for how sets are ordered.
export function matchedAgents(value: Value, agents: Agent[]): Agent[] {
  return agentsMatching(value.selector, agents)
}

// How another set relates to this one on one shared key, and where it actually
// bites: only agents both sets match ever see the conflict.
export interface KeyClash {
  other: Value
  // Agents matched by both sets, so the ones where the winner decides the key.
  agents: Agent[]
  // Whether the other set wins on those agents.
  wins: boolean
  // A tie on priority, decided by name, worth spelling out.
  tie: boolean
}

// clashesFor maps each of this set's keys to the other sets declaring it, worst
// first: real overrides (on shared agents) before conflicts that no agent can
// see. Feed it the agents to get concrete answers; with an empty list every
// clash comes back with no agents and the caller words it as a declaration
// overlap rather than an override.
export function clashesFor(value: Value, all: Value[], agents: Agent[]): Map<string, KeyClash[]> {
  const mine = matchedAgents(value, agents)
  const clashes = new Map<string, KeyClash[]>()

  for (const key of Object.keys(value.data ?? {})) {
    const others: KeyClash[] = []

    for (const other of all) {
      if (other.id === value.id || !(key in (other.data ?? {}))) continue
      const shared = mine.filter((agent) => matchesSelector(other.selector, agent.facts ?? {}))
      others.push({
        other,
        agents: shared,
        wins: winsOver(other, value),
        tie: other.priority === value.priority,
      })
    }

    if (others.length > 0) {
      others.sort(
        (a, b) =>
          Number(b.wins) - Number(a.wins) ||
          b.agents.length - a.agents.length ||
          layerOrder(b.other, a.other),
      )
      clashes.set(key, others)
    }
  }

  return clashes
}

// The keys of this set that another set overrides on at least one agent both
// match: the part of the set that never takes effect anywhere.
export function overriddenKeys(value: Value, all: Value[], agents: Agent[]): string[] {
  const clashes = clashesFor(value, all, agents)
  return [...clashes.entries()]
    .filter(([, list]) => list.some((clash) => clash.wins && clash.agents.length > 0))
    .map(([key]) => key)
}

// Whether a key's own name says its literal is a credential.
//
// The marker forms (ENC[...], env://, file://) are the declared way to keep a
// secret out of the console, but nothing stops an operator writing
// `api_token = "..."` as a plain literal, and the detail page rendered exactly
// that in full, next to a copy button. The console already answers this
// question once, for the agent enrolment token
// (features/access/components/AgentTokenSection.tsx): mask by default, reveal
// on request, copy without revealing.
//
// A name match is a heuristic and deliberately a generous one: masking a key
// that turns out to be a port number costs one click, and not masking a token
// costs it to every screen-share, recording and shoulder in the room.
const SENSITIVE_KEY = /pass|secret|token|key|credential/i

export function looksSensitive(key: string, value: string): boolean {
  return valueKind(value) === 'literal' && SENSITIVE_KEY.test(key)
}

// What to print for a value the controlplane resolves at dispatch.
//
// A sealed box's ciphertext carries nothing the "sealed" badge has not already
// said, and an ENC[AES256_GCM,data:...,iv:...,tag:...,type:str] blob wrapped
// over four lines is the most visually dominant thing in a card of a dozen
// keys. env:// and file:// are the opposite: the target is the whole point of
// the reference, so they are printed as written (and truncated by the layout,
// not here). The copy button still puts the exact literal on the clipboard.
export function markerDisplay(value: string): string {
  return valueKind(value) === 'sealed' ? 'ENC[…]' : value
}

// The two kinds of non-literal, counted apart. The header used to run every
// non-literal through one `Lock` fact ("N resolved at dispatch"), which reads
// as "N of these are secrets" - but an env:// or file:// reference is a
// dereference into the controlplane's own environment, not a sealed box, and
// this page's own marker table already distinguishes the two. Over-reporting
// how much of a set is sealed is the wrong direction to be wrong in.
export function markerCounts(data: Record<string, string>): { sealed: number; resolved: number } {
  let sealed = 0
  let resolved = 0
  for (const value of Object.values(data)) {
    const kind = valueKind(value)
    if (kind === 'sealed') sealed++
    else if (kind !== 'literal') resolved++
  }
  return { sealed, resolved }
}
