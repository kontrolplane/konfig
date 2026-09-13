import type { ActorKind, AuditEntry, AuditOutcome } from '@/lib/api/types'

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
export function outcomeVariant(outcome: AuditOutcome): 'success' | 'warning' | 'error' {
  switch (outcome) {
    case 'denied':
      return 'warning'
    case 'failure':
      return 'error'
    default:
      return 'success'
  }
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
export function actorLabel(entry: AuditEntry): string {
  if (entry.actor_kind === 'user') {
    return entry.actor_label || 'a user'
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

// Whether this action's `target` is an agent id, and therefore whether the
// target cell is a link to that host.
//
// The column was plain text, so the only way from "web-07 was converged at
// 03:00" to the host itself was retyping its name into the fleet list. But the
// column is not uniformly agent ids: `profile.converge` targets a profile,
// `orchestration.run` an orchestration, `secrets.reveal` a secret name. Linking
// those to /agents/<name> would hand an incident review a 404 wearing the
// clothes of a host page, which is worse than plain text - so the link is
// offered only for the actions whose target genuinely is a machine.
const AGENT_TARGET_ACTIONS = ['run.command', 'run.function', 'agent.'] as const

export function targetsAnAgent(action: string): boolean {
  return AGENT_TARGET_ACTIONS.some((prefix) => action.startsWith(prefix))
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
//
// 48 rather than the 72 this used to allow. A chip is a Badge, which is
// `whitespace-nowrap w-fit`, and the table's auto layout sizes the action column
// to its widest cell - so one 72-character selector pushed that column to around
// 400px and squeezed actor, target and outcome into what was left. The row now
// also clamps the chip visually (`max-w-64 truncate` in the view), and a shorter
// character cap keeps the truncated chip and the tooltip that reveals it from
// disagreeing about where the value ends.
const DETAIL_MAX = 48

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

// The keys `detailChips` dropped because their values are structures.
//
// Skipping them is still right for a one-line row, but skipping them *silently*
// was not: an action whose whole detail is `{selector: {...}}` rendered a row
// with no chips at all, indistinguishable from one the controlplane recorded no
// context for. The row now shows a `+N more` chip counting these and opens the
// full record in a dialog, the same shape the events tail already uses - so a
// dropped key is visible, and the thing it was dropped from is reachable.
export function structuredDetailKeys(detail: AuditEntry['detail']): string[] {
  if (!detail) return []
  return Object.entries(detail)
    .filter(([, value]) => value !== null && typeof value === 'object')
    .map(([key]) => key)
    .sort()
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

// Floored to the minute, which is what makes this safe to call during a render.
//
// It is read straight into the query key (`auditQuery({ since: ... })`), and an
// unfloored `new Date()` produces a different millisecond on every render: the
// key changed, react-query fetched, the fetch re-rendered, and the window
// filters put the page into a refetch loop that also grew a cache entry per
// pass. Only the `all` window escaped it, by returning undefined.
//
// A minute is the right granularity for a log that is read after an incident
// rather than during one - the boundary moves once a minute instead of once a
// frame, and the extra second of range costs a reviewer nothing.
export function windowSince(window: AuditWindow, now = new Date()): string | undefined {
  const hours: Record<Exclude<AuditWindow, 'all'>, number> = {
    '24h': 24,
    '7d': 24 * 7,
    '30d': 24 * 30,
  }
  if (window === 'all') return undefined
  const floored = Math.floor(now.getTime() / 60_000) * 60_000
  return new Date(floored - hours[window] * 60 * 60 * 1000).toISOString()
}
