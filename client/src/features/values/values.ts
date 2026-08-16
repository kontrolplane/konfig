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
