import { describe, expect, it } from 'vitest'
import type { AuditEntry } from '@/lib/api/types'
import {
  actorLabel,
  detailChips,
  outcomeVariant,
  structuredDetailKeys,
  targetsAnAgent,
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
describe('outcomeVariant', () => {
  it('gives a denial its own colour rather than folding it into failure', () => {
    expect(outcomeVariant('denied')).toBe('warning')
    expect(outcomeVariant('failure')).toBe('error')
    expect(outcomeVariant('denied')).not.toBe(outcomeVariant('failure'))
  })

  it('reads a success as a success', () => {
    expect(outcomeVariant('success')).toBe('success')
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

  // A Badge is nowrap and w-fit, and the table's auto layout sizes the action
  // column to its widest cell - so a 72-character chip pushed that column to
  // around 400px and squeezed actor, target and outcome into what was left. The
  // row clamps the chip visually too; this is the half that keeps the truncated
  // text and the tooltip revealing it from disagreeing about where it ends.
  it('keeps a chip short enough not to size the column on its own', () => {
    const [chip] = detailChips({ repo: 'x'.repeat(500) })
    expect(chip.length).toBeLessThanOrEqual('repo='.length + 48 + 1)
  })
})

// Skipping a nested value is right for a one-line row; skipping it silently was
// not. An action whose whole detail is `{selector: {...}}` rendered a row with
// no chips at all, which reads as an entry the controlplane recorded no context
// for. The row counts them as "+N more" and opens the record in a dialog.
describe('structuredDetailKeys', () => {
  it('names exactly the keys detailChips had to drop', () => {
    const detail = { ok: 1, selector: { role: 'web' }, hosts: [1, 2], note: '' }
    expect(structuredDetailKeys(detail)).toEqual(['hosts', 'selector'])
    expect(detailChips(detail)).toEqual(['ok=1'])
  })

  it('does not count a null as a structure', () => {
    expect(structuredDetailKeys({ missing: null, ok: 1 })).toEqual([])
  })

  it('handles an entry with no detail at all', () => {
    expect(structuredDetailKeys(undefined)).toEqual([])
  })
})

// The target column is a link only where the target is genuinely a machine.
// `/agents/$agentId` exists, and reaching the host an entry concerns used to
// mean retyping its name into the fleet list - but the column is not uniformly
// agent ids, and linking a secret name or a profile to /agents/<name> hands an
// incident review a 404 wearing the clothes of a host page.
describe('targetsAnAgent', () => {
  it('links the actions aimed at a host', () => {
    expect(targetsAnAgent('run.command')).toBe(true)
    expect(targetsAnAgent('run.function')).toBe(true)
    expect(targetsAnAgent('agent.converge')).toBe(true)
    expect(targetsAnAgent('agent.delete')).toBe(true)
  })

  it('leaves the actions aimed at something else as plain text', () => {
    expect(targetsAnAgent('profile.converge')).toBe(false)
    expect(targetsAnAgent('orchestration.run')).toBe(false)
    expect(targetsAnAgent('secrets.reveal')).toBe(false)
    expect(targetsAnAgent('gitsource.sync')).toBe(false)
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

  // The value goes straight into a react-query key, so two calls inside the same
  // minute have to be the same string. They were not: an unfloored `new Date()`
  // moved every millisecond, so selecting a window changed the key on every
  // render and the page refetched itself in a loop, leaking a cache entry each
  // pass.
  it('is stable within the minute, so the query key does not move', () => {
    const early = new Date('2026-08-16T12:00:00.001Z')
    const late = new Date('2026-08-16T12:00:59.999Z')
    expect(windowSince('24h', early)).toBe(windowSince('24h', late))
  })

  it('still advances once the minute turns over', () => {
    const before = new Date('2026-08-16T12:00:59.999Z')
    const after = new Date('2026-08-16T12:01:00.000Z')
    expect(windowSince('24h', before)).not.toBe(windowSince('24h', after))
  })
})
