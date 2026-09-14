import type { Agent, Value } from '@/lib/api/types'
import { agentsMatching, matchesSelector } from '@/lib/selector'
import { layerOrder, winsOver } from '@/features/profiles/layering'

// What a value set's data actually holds. A value is not always a literal: the
// controlplane resolves markers at dispatch time, so the console shows the
// marker and says what it is rather than pretending it is the value.
// Mirrors isSecretMarker in cmd/controlplane/main.go.
//
// `unreadable` is the total-mapping case, and it is not padding. `Value.data` is
// typed `{ [key: string]: string }`, but that type is a promise about the wire
// rather than a guarantee: a nil Go map already arrives as `null` (which is why
// every reader here says `?? {}`), and a json object, a number or a `null` in
// one of the values reaches this function as something with no `.startsWith` on
// it - a TypeError thrown mid-render, which the router turns into a blank page
// for the whole value set. A kind of its own is what lets the page say "the
// controlplane sent something that is not text" instead, which is the honest
// reading and is never blank.
export type ValueKind = 'literal' | 'sealed' | 'env' | 'file' | 'unreadable'

// Takes `unknown` rather than `string` for the reason above: every caller passes
// a value read out of `data`, and the type of what is actually in there is the
// one thing this function is not entitled to assume.
export function valueKind(value: unknown): ValueKind {
  if (typeof value !== 'string') return 'unreadable'
  if (value.startsWith('ENC[') && value.endsWith(']')) return 'sealed'
  if (value.startsWith('env://')) return 'env'
  if (value.startsWith('file://')) return 'file'
  return 'literal'
}

// A value the controlplane resolves at dispatch. `unreadable` is deliberately
// not one: nothing resolves it, and counting it as a marker would put it in the
// detail page's "N resolved at dispatch" line, which is a claim about what the
// controlplane will do with it.
export const isMarker = (value: unknown) => {
  const kind = valueKind(value)
  return kind !== 'literal' && kind !== 'unreadable'
}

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
      // Object.hasOwn rather than `key in`, which was wrong for a real key
      // name: `'toString' in {}` is true, and so is `__proto__`, `valueOf` and
      // `constructor`, because `in` walks the prototype chain. A set declaring
      // a key called any of those was reported as clashing with every other set
      // in the repo - phantom overrides on keys nobody else declares, which is
      // the console inventing dead config. json parsing makes `__proto__` an
      // own property, so it reaches this loop like any other key.
      if (other.id === value.id || !Object.hasOwn(other.data ?? {}, key)) continue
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

// How much of one value the page is allowed to paste into the DOM.
//
// A value's contents are unbounded - a rendered YAML document, a certificate, a
// base64 blob - and `data` arrives whole with the list, so nothing upstream caps
// it. Two megabytes in a single `<code>` is not a long cell, it is a layout and
// paint the browser spends seconds on and then a page that cannot be scrolled.
// Cutting the text is the honest degradation because the page says how much it
// cut and the copy affordance still copies every byte: the clipboard is not the
// DOM, so the operator who actually wants the whole thing is not the one paying
// for it. The rejected alternative was highlighting or virtualising the pane,
// which is CodeBlock's trade (it drops the colours past 100k and still renders
// every byte) and the wrong one here - this is one cell of a key/value table,
// not the document somebody came to read.
export const VALUE_RENDER_LIMIT = 4_000

// And how many keys of one set get laid out. The same argument one level up: a
// set with twenty thousand keys is twenty thousand subgrid rows, each with a
// clash note, and the page stops responding rather than rendering slowly. Past
// this the page says what it is not showing and points at "copy as json", which
// is complete.
export const ENTRY_RENDER_LIMIT = 500

// One key of a value set, reduced to exactly what a page may render.
//
// The shape exists for the sealed case. A sealed value's ciphertext is not
// rendered anywhere, and the way that is enforced is that it never leaves this
// file: `text` is empty for a sealed entry, so there is no string for a call
// site to put in a `<code>`, a `title`, a `data-` attribute or a tooltip by
// accident. The rejected alternative was passing the raw value through and
// having the view remember not to print it - which is the same promise made
// once per JSX branch, and there are seven branches.
export interface ValueEntry {
  key: string
  kind: ValueKind
  // The text that may be rendered - the first VALUE_RENDER_LIMIT characters of
  // the value, or '' for a sealed one.
  text: string
  // Characters in the full value, so a truncated cell can say what it is
  // holding back. Zero for a sealed entry: the ciphertext's length is the
  // plaintext's length plus a constant, so "sealed, 41 characters" tells a
  // reader over somebody's shoulder how long the secret is. Nothing derived
  // from a sealed value is on the page.
  length: number
  truncated: boolean
  // Formatting is part of some values (a rendered config file, a PEM block), so
  // the page keeps the newlines rather than collapsing them into one line.
  multiline: boolean
}

// A value that is not a string, as text, without trusting it to serialise.
// JSON.stringify throws on a cycle and on a BigInt, and a throw here is a blank
// page rather than a bad cell. Nothing the API sends can be cyclic - it came out
// of JSON.parse - but this function is not the place that knows that.
// `String(raw)` was the obvious alternative and renders an object as
// "[object Object]", which reads as a value the operator wrote.
function unreadableText(raw: unknown): string {
  try {
    return JSON.stringify(raw) ?? String(raw)
  } catch {
    return '(could not be read)'
  }
}

function entryFor(key: string, raw: unknown): ValueEntry {
  const kind = valueKind(raw)

  // The sealed branch returns before the value is touched at all.
  if (kind === 'sealed')
    return { key, kind, text: '', length: 0, truncated: false, multiline: false }

  const full = typeof raw === 'string' ? raw : unreadableText(raw)
  return {
    key,
    kind,
    text: full.slice(0, VALUE_RENDER_LIMIT),
    length: full.length,
    truncated: full.length > VALUE_RENDER_LIMIT,
    multiline: full.includes('\n'),
  }
}

// A value set's data as the page renders it: sorted by key, sealed values
// already withheld, long values already cut.
export function entriesOf(value: Value): ValueEntry[] {
  return Object.keys(value.data ?? {})
    .sort((a, b) => a.localeCompare(b))
    .map((key) => entryFor(key, (value.data as Record<string, unknown> | undefined)?.[key]))
}

// What a sealed key reads as on the clipboard. Not the ciphertext, and not
// nothing: a redacted set of keys is still the thing worth pasting into a pull
// request, which is the same line `konfig plan` holds - name the resources,
// never their contents.
export const SEALED_PLACEHOLDER = '<sealed>'

// The set's data as json for the copy affordance, with every sealed value
// replaced.
//
// The clipboard is the one path off this page that is not the DOM, and it is the
// path that ends up in a pull request, a ticket or a terminal. `copy as json`
// used to hand over `value.data` verbatim, so the one thing the product promises
// never to reveal was two clicks from a paste buffer.
//
// `json` is null when the object cannot be serialised at all, so the caller can
// report that instead of putting something untrue on the clipboard. `sealed` is
// how many keys were redacted, so the toast can say so - a silent redaction is
// its own trap, because the operator pastes it somewhere and believes it.
export function dataAsJson(value: Value): { json: string | null; sealed: number } {
  const data = (value.data ?? {}) as Record<string, unknown>
  const out: Record<string, unknown> = {}
  let sealed = 0

  for (const key of Object.keys(data).sort((a, b) => a.localeCompare(b))) {
    if (valueKind(data[key]) === 'sealed') {
      out[key] = SEALED_PLACEHOLDER
      sealed++
      continue
    }
    out[key] = data[key]
  }

  try {
    return { json: JSON.stringify(out, null, 2), sealed }
  } catch {
    return { json: null, sealed }
  }
}

// The whole value behind an entry, for the clipboard only: what the page
// renders is ValueEntry.text, which is capped at VALUE_RENDER_LIMIT, and a copy
// button that quietly handed over the first four thousand characters under the
// label "api_key copied" is the one thing a copy affordance must not do - the
// operator walks away and pastes a truncated secret into a terminal.
//
// Null for a sealed key, and for a key the set does not declare. Keeping that
// in the same function that lifts the cap is the point: this is the only place
// in the feature that can return an uncapped value, so it is also the only
// place that has to refuse a sealed one, and a caller that forgets the null
// copies nothing rather than copying a ciphertext.
export function fullText(value: Value, key: string): string | null {
  const data = (value.data ?? {}) as Record<string, unknown>
  if (!Object.hasOwn(data, key)) return null

  const raw = data[key]
  if (valueKind(raw) === 'sealed') return null
  return typeof raw === 'string' ? raw : unreadableText(raw)
}
