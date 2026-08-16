import type { Reactor } from '@/lib/api/types'
// The closed set of events konfig can emit, generated from pkg/events and held
// binding by TestConsoleCatalogueMatches: two copies of a closed set drift the
// moment one is edited, and that drift is what let the example repo carry two
// reactors on `beacon.disk_low` (the beacon emits `disk_high`) that validated
// clean, synced clean, and never fired.
import catalogue from '@/lib/event-catalogue.json'

export const EVENT_CATEGORIES: Record<string, string[]> = catalogue.categories
export const FLEET_FUNCTIONS: string[] = catalogue.functions

// The event pattern a reactor matches, as category.event; an empty field is a
// wildcard.
export function reactorPattern(reactor: Reactor): string {
  return `${reactor.category || '*'}.${reactor.event || '*'}`
}

// The event categories the controlplane emits about itself rather than about an
// agent (a sync, a schedule firing, an orchestration progressing). They carry no
// agent id, so a converge or run reactor watching one has nothing to act on.
// Worth saying on the page, because the reactor is otherwise perfectly valid and
// simply never does anything.
const orgScopedCategories = ['config', 'schedule', 'orchestration']

export function actsOnNoAgent(reactor: Reactor): boolean {
  return reactor.action !== 'webhook' && orgScopedCategories.includes(reactor.category)
}

// What the reactor fires at: the function it runs or the url it posts to. A
// converge reactor has no target of its own (it converges the matching agents),
// so this is empty and the caller words that case.
export function reactorTarget(reactor: Reactor): string {
  if (reactor.action === 'run') return reactor.function ?? ''
  if (reactor.action === 'webhook') return reactor.webhook_url ?? ''
  return ''
}

// Whether konfig can ever publish what this reactor is waiting for.
//
// Mirrors `events.KnownEvent` in pkg/events, wildcards and all: an empty
// category matches every event, and an empty event matches every event in its
// category. The two read the same generated catalogue, so they cannot disagree
// about what exists — only about how they word it.
//
// This is the quietest way to write dead config. A reactor whose pattern names
// nothing parses, validates against its action and its cron, syncs, and then sits
// there matching nothing forever; there is no failure anywhere to notice. The
// console has the reactor in front of the reader, so it is the right place to say
// so — `konfig validate` already refuses it at author time, and this catches the
// reactor that predates the check.
export function knownEvent(category: string, event: string): boolean {
  if (!event) return !category || category in EVENT_CATEGORIES
  if (!category) return Object.values(EVENT_CATEGORIES).some((events) => events.includes(event))
  return (EVENT_CATEGORIES[category] ?? []).includes(event)
}

// Why this reactor can never fire, in words, or null when it can.
//
// The message names where the event *does* live when it exists under another
// category, because the usual cause is the right event in the wrong place rather
// than an invented one — the same reasoning `konfig validate` uses.
export function deadPatternReason(reactor: Reactor): string | null {
  const { category, event } = reactor

  if (knownEvent(category, event)) return null

  if (category && !(category in EVENT_CATEGORIES)) {
    return `konfig emits no "${category}" events. the categories are: ${Object.keys(EVENT_CATEGORIES).sort().join(', ')}.`
  }

  const elsewhere = Object.entries(EVENT_CATEGORIES)
    .filter(([, events]) => events.includes(event))
    .map(([name]) => name)

  if (elsewhere.length > 0) {
    return `konfig emits "${event}" under ${elsewhere.join(' and ')}, not under "${category}".`
  }

  return `konfig never emits "${category}.${event}". ${category} emits: ${(EVENT_CATEGORIES[category] ?? []).join(', ')}.`
}

// Whether a `run` reactor names a function konfig can actually dispatch. Same
// class of dead config as the pattern: it parses, it syncs, and the fan-out it
// was meant to cause never happens.
export function unknownFunction(reactor: Reactor): string | null {
  if (reactor.action !== 'run') return null
  const fn = reactor.function ?? ''
  if (!fn || FLEET_FUNCTIONS.includes(fn)) return null
  return `konfig has no "${fn}" function. the functions are: ${FLEET_FUNCTIONS.join(', ')}.`
}
