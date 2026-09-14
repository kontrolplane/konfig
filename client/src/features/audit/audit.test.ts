import { describe, expect, it } from 'vitest'
import type { AuditEntry } from '@/lib/api/types'
import type { AuditOutcome } from '@/lib/api/types'
import {
  AUDIT_FILTER_INITIAL,
  actorLabel,
  auditOutcomeVariant,
  auditRequest,
  changeAuditFilter,
  detailChips,
  windowSince,
} from '@/features/audit/audit'

const entry = (over: Partial<AuditEntry> = {}): AuditEntry => ({
  id: 'e1',
  organisation_id: 'o1',
  actor_kind: 'user',
  action: 'run.command',
  outcome: 'success',
  created_at: '2026-08-16T10:00:00Z',
  ...over,
})

// The one that is easy to get backwards. A denial is somebody attempting what
// they are not allowed to, and it appears nowhere else in the console; a
// failure is something that ran and broke, which the job list already reports.
// Ranking denial below failure would bury exactly the entry a review is
// scanning for.
describe('auditOutcomeVariant', () => {
  it('gives a denial its own colour rather than folding it into failure', () => {
    expect(auditOutcomeVariant('denied')).toBe('warning')
    expect(auditOutcomeVariant('failure')).toBe('error')
    expect(auditOutcomeVariant('denied')).not.toBe(auditOutcomeVariant('failure'))
  })

  it('reads a success as a success', () => {
    expect(auditOutcomeVariant('success')).toBe('success')
  })

  // The one that mattered enough to change the signature. The old `default:`
  // answered `success`, so a newer controlplane's fourth outcome rendered in the
  // green that means "allowed, and it worked" - the console claiming an
  // all-clear about a record it cannot read.
  it('does not read an outcome it has never heard of as a success', () => {
    const unknown = auditOutcomeVariant('quarantined' as AuditOutcome)

    expect(unknown).toBe('outline')
    expect(unknown).not.toBe('success')
    expect([
      auditOutcomeVariant('success'),
      auditOutcomeVariant('failure'),
      auditOutcomeVariant('denied'),
    ]).not.toContain(unknown)
  })

  // A bare object literal carries Object.prototype, so an outcome of
  // `constructor` or `toString` off the wire used to answer with a function
  // where the fallback should have run.
  it('does not answer with something off Object.prototype', () => {
    for (const key of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
      expect(auditOutcomeVariant(key as AuditOutcome)).toBe('outline')
    }
  })
})

// actorLabel names who or what did something. The label is stored beside the id
// precisely so an entry survives a rename or a departure, and a user row with no
// label is still a user rather than a blank. "What converged this host at 03:00"
// is answered by a rule, so a rule's kind and name are both shown rather than
// the kind alone. A forge push has nobody signed in, and calling it "system"
// would hide that an outside caller holding the capability url started it -
// which is why the controlplane records it as `webhook`.
describe('actorLabel', () => {
  it('names a person by the label captured at the time', () => {
    expect(actorLabel(entry({ actor_kind: 'user', actor_label: 'levi@example.test' }))).toBe(
      'levi@example.test',
    )
  })

  it('does not render an empty cell for a user whose label is missing', () => {
    expect(actorLabel(entry({ actor_kind: 'user', actor_label: '' }))).toBe('a user')
  })

  it('names the rule for a machine actor', () => {
    expect(actorLabel(entry({ actor_kind: 'schedule', actor_label: 'nightly_converge' }))).toBe(
      'schedule nightly_converge',
    )
    expect(actorLabel(entry({ actor_kind: 'reactor', actor_label: 'restart_nginx' }))).toBe(
      'reactor restart_nginx',
    )
  })

  it('keeps a webhook distinguishable from konfig itself', () => {
    expect(actorLabel(entry({ actor_kind: 'webhook' }))).toBe('webhook')
    expect(actorLabel(entry({ actor_kind: 'system' }))).toBe('konfig itself')
  })

  // An unlabelled user row still identifies somebody: the id is what the record
  // was handed, and an audit row that drops it in favour of "a user" is the
  // console losing the only evidence of who this was.
  it('falls back to the actor id before it falls back to a person-shaped blank', () => {
    expect(actorLabel(entry({ actor_kind: 'user', actor_label: '', actor_id: 'u-7' }))).toBe('u-7')
    expect(actorLabel(entry({ actor_kind: 'user' }))).toBe('a user')
  })

  // Totality. A kind this build has never heard of renders as itself: reading it
  // as "konfig itself" would attribute a person's action to the system, and
  // rendering nothing would make the entry look like it never happened.
  it('renders an actor kind it does not know rather than a default', () => {
    const kind = 'api_token' as AuditEntry['actor_kind']

    expect(actorLabel(entry({ actor_kind: kind }))).toBe('api_token')
    expect(actorLabel(entry({ actor_kind: kind, actor_label: 'ci' }))).toBe('api_token ci')
    expect(actorLabel(entry({ actor_kind: kind }))).not.toBe('konfig itself')
  })
})

// A row is one line. A nested object stringifies to [object Object] or to a
// wall of JSON, neither of which is readable there.
//
// Truncation is about legibility, not safety: the controlplane already refuses
// to store arguments. A long value must not push the timestamp off the screen.
describe('detailChips', () => {
  it('renders scalars as key=value, in a stable order', () => {
    expect(detailChips({ targets: 12, selector: 'role=web', batch: '25%' })).toEqual([
      'batch=25%',
      'selector=role=web',
      'targets=12',
    ])
  })

  it('drops empty values rather than rendering key=', () => {
    expect(detailChips({ targets: 3, note: '', missing: null, absent: undefined })).toEqual([
      'targets=3',
    ])
  })

  it('skips nested structures instead of stringifying them', () => {
    expect(detailChips({ ok: 1, nested: { a: 1 }, list: [1, 2] })).toEqual(['ok=1'])
  })

  it('truncates a long value and marks that it did', () => {
    const [chip] = detailChips({ repo: 'x'.repeat(500) })
    expect(chip.length).toBeLessThan(100)
    expect(chip.endsWith('…')).toBe(true)
  })

  it('handles an entry with no detail at all', () => {
    expect(detailChips(undefined)).toEqual([])
  })
})

// "all time" is the absence of a filter, not a very old timestamp: sending one
// would make the controlplane's `IS NULL` fast path never apply.
describe('windowSince', () => {
  const now = new Date('2026-08-16T12:00:00Z')

  it('expresses all time as no filter', () => {
    expect(windowSince('all', now)).toBeUndefined()
  })

  it('counts back from now', () => {
    expect(windowSince('24h', now)).toBe('2026-08-15T12:00:00.000Z')
    expect(windowSince('7d', now)).toBe('2026-08-09T12:00:00.000Z')
    expect(windowSince('30d', now)).toBe('2026-07-17T12:00:00.000Z')
  })
})

// The filter state, which is the page's whole interaction story: two
// server-side filters and a page index that the filters have to reset.
describe('changeAuditFilter', () => {
  const now = new Date('2026-08-16T12:00:00Z')

  // Without this an operator on page 4 of an unfiltered log who narrows to one
  // action is left asking for offset 75 of a 20-row result: an empty table,
  // which on this page reads as "nothing happened" rather than "you are past
  // the end".
  it('sends both filters back to the first page', () => {
    const onPageFour = { ...AUDIT_FILTER_INITIAL, page: 4 }

    expect(changeAuditFilter(onPageFour, { action: 'agent.delete' }, now).page).toBe(0)
    expect(changeAuditFilter(onPageFour, { window: '7d' }, now).page).toBe(0)
  })

  // The bug this shape exists to stop: `since: windowSince(window)` computed in
  // the render is a different instant every pass, so the query key changed on
  // every render, React Query fetched the new key, the answer re-rendered, and
  // the page refetched for as long as it was open. Resolving it once - here -
  // is what makes the key stable.
  it('resolves the window to one pinned instant', () => {
    const filtered = changeAuditFilter(AUDIT_FILTER_INITIAL, { window: '24h' }, now)

    expect(filtered.since).toBe('2026-08-15T12:00:00.000Z')
    // A later call with a later clock does not move it; only choosing a window
    // does.
    expect(changeAuditFilter(filtered, { action: 'run.command' }, new Date()).since).toBe(
      filtered.since,
    )
  })

  it('expresses all time as no filter at all', () => {
    const filtered = changeAuditFilter(AUDIT_FILTER_INITIAL, { window: '30d' }, now)

    expect(changeAuditFilter(filtered, { window: 'all' }, now).since).toBeUndefined()
  })
})

// What reaches the wire, and the key `features/list-failure.test.tsx` seeds.
describe('auditRequest', () => {
  it('asks for the unfiltered first page on arrival', () => {
    expect(auditRequest(AUDIT_FILTER_INITIAL, 25)).toEqual({
      action: undefined,
      since: undefined,
      limit: 25,
      offset: 0,
    })
  })

  // 'all' is the select's word for "no filter" and is not an action the
  // controlplane has: its action filter is exact equality, so `action=all`
  // matches nothing and a full log would read as empty.
  it('never sends the page word for no filter as an action', () => {
    expect(auditRequest({ ...AUDIT_FILTER_INITIAL, action: 'all' }, 25).action).toBeUndefined()
    expect(auditRequest({ ...AUDIT_FILTER_INITIAL, action: 'secrets.reveal' }, 25).action).toBe(
      'secrets.reveal',
    )
  })

  // The boundary the pager and this have to agree on: page 1 starts at the
  // 26th row of a 25-row page, not the 25th.
  it('counts the offset from the page index', () => {
    expect(auditRequest({ ...AUDIT_FILTER_INITIAL, page: 1 }, 25).offset).toBe(25)
    expect(auditRequest({ ...AUDIT_FILTER_INITIAL, page: 2 }, 25).offset).toBe(50)
  })
})
