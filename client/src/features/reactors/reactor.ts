import type { Reactor, ReactorAction } from '@/lib/api/types'
// The closed set of events konfig can emit, generated from pkg/events and held
// binding by TestConsoleCatalogueMatches: two copies of a closed set drift the
// moment one is edited, and that drift is what let the example repo carry two
// reactors on `beacon.disk_low` (the beacon emits `disk_high`) that validated
// clean, synced clean, and never fired.
import catalogue from '@/lib/event-catalogue.json'

export const EVENT_CATEGORIES: Record<string, string[]> = catalogue.categories
export const FLEET_FUNCTIONS: string[] = catalogue.functions

// Set views of the same catalogue, built once at module load. The dead-pattern
// and unknown-function checks run per row of the reactors list, and the
// wildcard-category case was an `Object.values(...).some(includes)` over every
// event konfig emits for every reactor on every render. The catalogue is a
// static import, so there is nothing for these to fall behind.
const EVENTS_BY_CATEGORY = new Map(
  Object.entries(EVENT_CATEGORIES).map(([name, events]): [string, ReadonlySet<string>] => [
    name,
    new Set(events),
  ]),
)
const ALL_EVENTS = new Set(Object.values(EVENT_CATEGORIES).flat())
const FUNCTION_SET = new Set(FLEET_FUNCTIONS)

// The actions this build understands, as a Record over the narrowed union
// rather than an array of literals. A Record is total by type: the day
// pkg/types grows a fourth action kind and `ReactorAction` regenerates, this
// object stops compiling and every mapping below has to be answered
// deliberately. An array of strings would have compiled unchanged, and the new
// action would have reached the page as whatever the default branch said.
//
// Totality matters more here than anywhere else in the console. `types.Reactor`
// models Action as a bare Go string, so the wire can carry an action this build
// has never heard of, and a reactor is the one object that acts with nobody
// watching. An action the console does not understand, rendered as "converge",
// is a claim that the controlplane will re-apply desired state across the fleet
// unattended - a lie about what happens to somebody's machines. The only safe
// answer is to say the console cannot say.
const KNOWN_ACTIONS: Record<ReactorAction, true> = { converge: true, run: true, webhook: true }

// Read off the record rather than written out again, so the sentence that lists
// the actions cannot fall behind the set.
export const REACTOR_ACTIONS = Object.keys(KNOWN_ACTIONS) as ReactorAction[]

export function isKnownAction(action: string): action is ReactorAction {
  return Object.hasOwn(KNOWN_ACTIONS, action)
}

// What a reactor does when it fires, as a closed set with the unrecognised case
// *in* it rather than beside it.
//
// Both views used to ask `action === 'webhook'`, then `action === 'run'`, and
// treat everything left as converge. Three ternaries across View.tsx and
// Detail.tsx therefore printed the word "converge" - and converge's wording,
// "the event's agent" - next to a reactor whose action neither of them
// recognised. A discriminated union makes the fourth case something a call site
// has to name.
export type ReactorEffect =
  | { kind: 'converge' }
  | { kind: 'run'; function: string }
  | { kind: 'webhook'; url: string }
  | { kind: 'unknown'; action: string }

export function reactorEffect(reactor: Reactor): ReactorEffect {
  // Narrowed through a local rather than switching on `reactor.action`
  // directly: the guard's predicate is what turns the field's declared `string`
  // into the union, and a local makes that narrowing survive the switch below.
  const action = reactor.action
  if (!isKnownAction(action)) return { kind: 'unknown', action }

  // Exhaustive over ReactorAction with no default clause, so a new action kind
  // is a compile error in a second place: the record above says the set changed,
  // this says nobody decided what the new member does.
  switch (action) {
    case 'converge':
      return { kind: 'converge' }
    case 'run':
      return { kind: 'run', function: reactor.function ?? '' }
    case 'webhook':
      return { kind: 'webhook', url: reactor.webhook_url ?? '' }
  }
}

// What the action's target row is called, per action kind. Total over the
// narrowed union for the same reason as the record above; an action the console
// does not know gets a label that promises nothing, because the row's value
// says the console cannot name a target.
const TARGET_LABELS: Record<ReactorAction, string> = {
  converge: 'converges',
  run: 'function',
  webhook: 'webhook url',
}

export function targetLabel(action: string): string {
  return isKnownAction(action) ? TARGET_LABELS[action] : 'target'
}

// An action string this build has never heard of.
//
// Not dead config like the two checks further down, and deliberately worded as
// the console's own gap rather than the reactor's: a repo declaring
// `action = "quarantine"` against a newer controlplane is perfectly valid, and
// this console simply cannot say what firing it will do. What it must never do
// is guess, so every surface that would otherwise word the effect says this
// instead.
export function unrecognisedAction(reactor: Reactor): string | null {
  if (isKnownAction(reactor.action)) return null
  return `this console does not recognise the "${reactor.action}" action, so it cannot say what this reactor does when it fires. the actions it knows are: ${REACTOR_ACTIONS.join(', ')}.`
}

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
  // Only the two actions that are agent-scoped. The test was
  // `action !== 'webhook'`, which swept an unrecognised action in with converge
  // and run - and the page then told the operator "this <action> has nothing to
  // act on", which is a claim about what an action does, made about an action
  // the console cannot describe.
  const kind = reactorEffect(reactor).kind
  if (kind !== 'converge' && kind !== 'run') return false
  return orgScopedCategories.includes(reactor.category)
}

// What the reactor fires at: the function it runs or the url it posts to. A
// converge reactor has no target of its own (it converges the matching agents),
// so this is empty and the caller words that case.
export function reactorTarget(reactor: Reactor): string {
  const effect = reactorEffect(reactor)
  if (effect.kind === 'run') return effect.function
  if (effect.kind === 'webhook') return effect.url
  // Three different facts reach this line as the same empty string: a converge
  // has no target by design, a run or webhook is missing the one it needs, and
  // an unrecognised action has none this console can name. Reading the effect
  // kind is how a caller tells them apart - this stays because it is also the
  // list's search haystack, where all three are equally "nothing to match".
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
  if (!event) return !category || EVENTS_BY_CATEGORY.has(category)
  if (!category) return ALL_EVENTS.has(event)
  return EVENTS_BY_CATEGORY.get(category)?.has(event) ?? false
}

// Why this reactor can never fire, in words, or null when it can.
//
// The message names where the event *does* live when it exists under another
// category, because the usual cause is the right event in the wrong place rather
// than an invented one — the same reasoning `konfig validate` uses.
export function deadPatternReason(reactor: Reactor): string | null {
  const { category, event } = reactor

  if (knownEvent(category, event)) return null

  // Map lookups rather than `in`, here and in knownEvent: `in` walks the
  // prototype chain, so a category spelled `constructor` read as one konfig
  // emits.
  if (category && !EVENTS_BY_CATEGORY.has(category)) {
    return `konfig emits no "${category}" events. the categories are: ${Object.keys(EVENT_CATEGORIES).sort().join(', ')}.`
  }

  const elsewhere = Object.entries(EVENT_CATEGORIES)
    .filter(([, events]) => events.includes(event))
    .map(([name]) => name)

  if (elsewhere.length > 0) {
    return `konfig emits "${event}" under ${elsewhere.join(' and ')}, not under "${category}".`
  }

  return `konfig never emits "${category}.${event}". ${category} emits: ${[...(EVENTS_BY_CATEGORY.get(category) ?? [])].join(', ')}.`
}

// Whether a `run` reactor names a function konfig can actually dispatch. Same
// class of dead config as the pattern: it parses, it syncs, and the fan-out it
// was meant to cause never happens.
export function unknownFunction(reactor: Reactor): string | null {
  const effect = reactorEffect(reactor)
  if (effect.kind !== 'run') return null
  const fn = effect.function
  if (!fn || FUNCTION_SET.has(fn)) return null
  return `konfig has no "${fn}" function. the functions are: ${FLEET_FUNCTIONS.join(', ')}.`
}
