import type { ActorKind, AuditEntry, AuditOutcome } from '@/lib/api/types'
import type { AuditFilter } from '@/features/audit/queries'

// Reading the audit log for display.
//
// The log answers one question — who aimed what at which hosts — and the console
// is where it is read after an incident rather than during one, so what matters
// is that a row is legible without a lookup. Three things need deciding, and each
// is a judgement rather than a rendering detail, which is why they live here with
// tests rather than inline in the page.

// The actions the controlplane records, in the order they are offered as a
// filter: the fleet-wide ones first, because "what ran across the fleet" is the
// question an incident review opens with.
//
// The controlplane's action filter is exact equality rather than a prefix, so the
// console offers the known set instead of a text box that silently matches
// nothing when someone types `run.` and expects both run actions.
export const AUDIT_ACTIONS = [
  'run.command',
  'run.function',
  'agent.converge',
  'agent.apply',
  'agent.delete',
  'profile.converge',
  'orchestration.run',
  'gitsource.set',
  'gitsource.sync',
  'secrets.reveal',
] as const

// How an outcome reads.
//
// `denied` is deliberately not the least-alarming of the three. A failure is
// something that ran and broke, which the job list already reports; a denial is
// somebody attempting what they are not allowed to, which is the entry an
// incident review is actually scanning for and which appears nowhere else in the
// console. It gets the amber that draws the eye, and failure keeps the red that
// means "this broke".
//
// Named `auditOutcomeVariant` rather than `outcomeVariant`, which is what it was
// called: `@/components/status-variant` (re-exported from
// `@/components/StatusBadge`, and imported by the events feed) exports a
// different `outcomeVariant(status, failed)` over an unrelated map. Two
// same-named functions with incompatible signatures, both in scope across
// features, is one wrong import away from an audit row coloured by a job's
// table - and the failure mode is silent, because both return a Badge variant.
export type AuditOutcomeVariant = 'success' | 'warning' | 'error' | 'outline'

// Written as a Record so the generated AuditOutcome union is checked
// exhaustively: a fourth outcome added to pkg/types is a compile error here
// rather than a pill that renders as whatever UNKNOWN is.
const OUTCOME: Record<AuditOutcome, AuditOutcomeVariant> = {
  success: 'success',
  failure: 'error',
  denied: 'warning',
}

// Read through a Map rather than by indexing the record, for the same reason
// `components/status-variant.ts` does: an object literal carries
// Object.prototype, so an outcome of `toString` off the wire answers with a
// function instead of undefined and the fallback never runs.
const BY_OUTCOME = new Map<string, AuditOutcomeVariant>(Object.entries(OUTCOME))

// What an outcome word this console has never heard of reads as.
//
// Not `success`, which is what the old `default:` branch answered with - so a
// newer controlplane's fourth outcome (a `quarantined`, a `throttled`) would
// have rendered in the green that means "this was allowed and it worked". On a
// compliance surface that is the worst available answer: the entry is there, the
// console cannot read it, and it claims everything is fine.
//
// `outline` is the console's existing reading for a status it cannot interpret
// (status-variant.ts, UNKNOWN) - the one badge variant with no tint at all, so
// it is visibly not one of the three outcome hues while the word itself is still
// rendered beside it. The operator loses the colour cue and keeps the fact.
const UNKNOWN_OUTCOME: AuditOutcomeVariant = 'outline'

export function auditOutcomeVariant(outcome: AuditOutcome): AuditOutcomeVariant {
  return BY_OUTCOME.get(outcome) ?? UNKNOWN_OUTCOME
}

// Who did it, in one line.
//
// A person is their email, captured at the time, so an entry still reads after a
// rename or a departure — which is the whole reason the label is stored beside
// the id rather than joined at read time. A machine actor is its kind and the
// rule's name (`schedule nightly_converge`), because "what converged this host at
// 03:00" is answered by a rule and the event that tripped it, not by a person.
//
// `system` with no label is the one case with nothing better to say, and it says
// so in words rather than rendering an empty cell that reads as missing data.
//
// A user row with no label falls back to the actor id before it falls back to
// "a user": the id is the only thing left that identifies who this was, and on a
// compliance surface an anonymous row where the record actually names somebody
// is the console losing evidence it was handed. "a user" stays for an entry that
// carries neither.
//
// An actor kind this console has never heard of is returned as itself rather
// than being folded into a default. A newer controlplane's actor kind rendering
// as "konfig itself" would attribute somebody's action to the system, which is
// a false statement about who did it.
export function actorLabel(entry: AuditEntry): string {
  if (entry.actor_kind === 'user') {
    return entry.actor_label || entry.actor_id || 'a user'
  }
  if (entry.actor_label) {
    return `${entry.actor_kind} ${entry.actor_label}`
  }
  return entry.actor_kind === 'system' ? 'konfig itself' : entry.actor_kind
}

// Whether the actor is a person, which is what decides between an avatar and a
// plain machine label in the row.
export function isPerson(kind: ActorKind): boolean {
  return kind === 'user'
}

// The structured context, as chips.
//
// `detail` is a free-form map the controlplane fills per action, so the console
// cannot assume any particular key. Two rules keep it readable rather than
// letting an unfamiliar action dump JSON across the row: values are rendered as
// scalars only, and anything long is truncated — a selector summary is worth
// showing, a nested object is not, and neither is a thousand-character string
// that would push the timestamp off the screen.
//
// Nothing here is a security boundary: the controlplane already refuses to store
// arguments, so a detail map holds counts, ids and selectors by construction. The
// truncation is about legibility.
const DETAIL_MAX = 72

// Objects and arrays are skipped rather than stringified: a row is one line,
// and a nested structure is not readable as one.
//
// Stable order, so two entries of the same action line up column-wise when read
// down the page rather than shuffling with object key order.
export function detailChips(detail: AuditEntry['detail']): string[] {
  if (!detail) return []

  const chips: string[] = []
  for (const [key, value] of Object.entries(detail)) {
    if (value === null || value === undefined || value === '') continue
    if (typeof value === 'object') continue

    const rendered = String(value)
    chips.push(
      `${key}=${rendered.length > DETAIL_MAX ? `${rendered.slice(0, DETAIL_MAX)}…` : rendered}`,
    )
  }
  return chips.sort()
}

// The `since` filter, as the three windows a review actually uses. Returned as an
// RFC3339 string because that is what the controlplane parses; `undefined` means
// no filter, which is how "all time" is expressed.
export const AUDIT_WINDOWS = [
  { value: 'all', label: 'all time' },
  { value: '24h', label: 'last 24 hours' },
  { value: '7d', label: 'last 7 days' },
  { value: '30d', label: 'last 30 days' },
] as const

export type AuditWindow = (typeof AUDIT_WINDOWS)[number]['value']

export function windowSince(window: AuditWindow, now = new Date()): string | undefined {
  const hours: Record<Exclude<AuditWindow, 'all'>, number> = {
    '24h': 24,
    '7d': 24 * 7,
    '30d': 24 * 30,
  }
  if (window === 'all') return undefined
  return new Date(now.getTime() - hours[window] * 60 * 60 * 1000).toISOString()
}

// What the page is currently asking for: the two server-side filters and the
// page index, as one value.
//
// One value rather than three `useState`s because the three are not independent
// - narrowing a filter has to put the reader back on the first page - and
// because `since` has to be *pinned*. The page used to compute
// `since: windowSince(window)` inline in its render, which is a fresh timestamp
// every render: the query key changed on each pass, so React Query saw a new
// query, fetched it, re-rendered on the answer, and fetched again. A filtered
// audit read hammered the controlplane for as long as the tab was open, and the
// one window that did not (all time, which is `undefined`) is the default, which
// is why it survived review.
//
// So the instant is resolved once, when the window is chosen, and carried in
// state from there. It also happens to be the more honest reading: "the last 24
// hours" means the 24 hours before the operator asked, not a boundary that
// creeps forward under a review.
export interface AuditFilterState {
  action: string
  window: AuditWindow
  // The window resolved to an RFC3339 instant, or undefined for "all time".
  since?: string
  // 0-indexed, as Pagination expects.
  page: number
}

export const AUDIT_FILTER_INITIAL: AuditFilterState = {
  action: 'all',
  window: 'all',
  since: undefined,
  page: 0,
}

// A filter change, which is always also a return to the first page.
//
// Staying on page 4 of an unfiltered log after narrowing to one action lands on
// an offset past the end of the result: an empty table, which reads as "nothing
// happened" rather than "you are past the end". `Pagination` does clamp a page
// index it can see is out of range, but it can only do that once a smaller
// `total` has arrived - so without this the operator sees the empty page first.
//
// `now` is a parameter so the pinning above is testable without mocking the
// clock.
export function changeAuditFilter(
  state: AuditFilterState,
  change: { action?: string; window?: AuditWindow },
  now = new Date(),
): AuditFilterState {
  const window = change.window ?? state.window
  return {
    action: change.action ?? state.action,
    window,
    // Only re-resolved when the window itself changed: an action change must not
    // move the boundary of the window the operator is reading.
    since: change.window === undefined ? state.since : windowSince(window, now),
    page: 0,
  }
}

// The filter state as the request the controlplane takes.
//
// `action: 'all'` is the page's word for "no filter" and must not reach the wire
// - the controlplane's action filter is exact equality, so `action=all` matches
// nothing and the log would read as empty. Undefined is how "no filter" is
// expressed, and it is also what `features/list-failure.test.tsx` pins as this
// page's key on arrival.
export function auditRequest(state: AuditFilterState, limit: number): AuditFilter {
  return {
    action: state.action === 'all' ? undefined : state.action,
    since: state.since,
    limit,
    offset: state.page * limit,
  }
}
