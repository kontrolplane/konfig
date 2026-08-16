import { describe, expect, it } from 'vitest'
import type { AuditEntry } from '@/lib/api/types'
import { actorLabel, detailChips, outcomeVariant, windowSince } from '@/features/audit/audit'

const entry = (over: Partial<AuditEntry> = {}): AuditEntry => ({
  id: 'e1',
  organisation_id: 'o1',
  actor_kind: 'user',
  action: 'run.command',
  outcome: 'success',
  created_at: '2026-08-16T10:00:00Z',
  ...over,
})

describe('outcomeVariant', () => {
  // The one that is easy to get backwards. A denial is somebody attempting what
  // they are not allowed to, and it appears nowhere else in the console; a
  // failure is something that ran and broke, which the job list already reports.
  // Ranking denial below failure would bury exactly the entry a review is
  // scanning for.
  it('gives a denial its own colour rather than folding it into failure', () => {
    expect(outcomeVariant('denied')).toBe('warning')
    expect(outcomeVariant('failure')).toBe('error')
    expect(outcomeVariant('denied')).not.toBe(outcomeVariant('failure'))
  })

  it('reads a success as a success', () => {
    expect(outcomeVariant('success')).toBe('success')
  })
})

describe('actorLabel', () => {
  it('names a person by the label captured at the time', () => {
    expect(actorLabel(entry({ actor_kind: 'user', actor_label: 'levi@example.test' }))).toBe(
      'levi@example.test',
    )
  })

  // The label is stored beside the id precisely so an entry survives a rename or
  // a departure. A user row with no label is still a user, not a blank.
  it('does not render an empty cell for a user whose label is missing', () => {
    expect(actorLabel(entry({ actor_kind: 'user', actor_label: '' }))).toBe('a user')
  })

  // "what converged this host at 03:00" is answered by a rule, so the rule's kind
  // and name are both shown rather than the kind alone.
  it('names the rule for a machine actor', () => {
    expect(actorLabel(entry({ actor_kind: 'schedule', actor_label: 'nightly_converge' }))).toBe(
      'schedule nightly_converge',
    )
    expect(actorLabel(entry({ actor_kind: 'reactor', actor_label: 'restart_nginx' }))).toBe(
      'reactor restart_nginx',
    )
  })

  // A forge push has nobody signed in, and calling it "system" would hide that an
  // outside caller holding the capability url started it — which is exactly why
  // the controlplane records it as `webhook`.
  it('keeps a webhook distinguishable from konfig itself', () => {
    expect(actorLabel(entry({ actor_kind: 'webhook' }))).toBe('webhook')
    expect(actorLabel(entry({ actor_kind: 'system' }))).toBe('konfig itself')
  })
})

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

  // A row is one line. A nested object stringifies to [object Object] or to a
  // wall of JSON, neither of which is readable there.
  it('skips nested structures instead of stringifying them', () => {
    expect(detailChips({ ok: 1, nested: { a: 1 }, list: [1, 2] })).toEqual(['ok=1'])
  })

  // Truncation is about legibility, not safety: the controlplane already refuses
  // to store arguments. A long value must not push the timestamp off the screen.
  it('truncates a long value and marks that it did', () => {
    const [chip] = detailChips({ repo: 'x'.repeat(500) })
    expect(chip.length).toBeLessThan(100)
    expect(chip.endsWith('…')).toBe(true)
  })

  it('handles an entry with no detail at all', () => {
    expect(detailChips(undefined)).toEqual([])
  })
})

describe('windowSince', () => {
  const now = new Date('2026-08-16T12:00:00Z')

  // "all time" is the absence of a filter, not a very old timestamp: sending one
  // would make the controlplane's `IS NULL` fast path never apply.
  it('expresses all time as no filter', () => {
    expect(windowSince('all', now)).toBeUndefined()
  })

  it('counts back from now', () => {
    expect(windowSince('24h', now)).toBe('2026-08-15T12:00:00.000Z')
    expect(windowSince('7d', now)).toBe('2026-08-09T12:00:00.000Z')
    expect(windowSince('30d', now)).toBe('2026-07-17T12:00:00.000Z')
  })
})
