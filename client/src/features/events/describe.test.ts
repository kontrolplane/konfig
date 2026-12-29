import { describe as group, expect, it } from 'vitest'

import type { FleetEvent } from '@/lib/api/types'
import { describe, outcome, reportLine, text } from './describe'

// What one event says in the detail column.
//
// The column is the whole of what an event is on this page: the row beside it
// carries a timestamp, a type and a hostname, and none of those says what
// happened. So the one thing this must never answer is nothing at all - and
// "nothing at all" is not a hypothetical, because agents and the controlplane
// both emit events and both upgrade independently of the console. A pair this
// bundle has never heard of arrives on any given Tuesday.

const ev = (category: string, name: string, data?: Record<string, unknown>): FleetEvent => ({
  id: 'ev-1',
  category,
  name,
  agent_id: 'web-01',
  timestamp: '2026-08-26T08:00:00Z',
  data,
})

group('an event type this console has never seen', () => {
  it('shows what the payload carries rather than an empty cell', () => {
    expect(
      describe(ev('patch', 'advisory_published', { cve: 'CVE-2026-1', severity: 'high' })),
    ).toBe('cve=CVE-2026-1  severity=high')
  })

  // The payload keys are the last resort rather than the first: "path, mode"
  // says less than "path=/etc/hosts". But a payload whose values are all empty
  // still has keys, and naming them is the difference between "the console does
  // not read this event" and a blank row.
  it('falls back to the keys when every value is empty', () => {
    expect(describe(ev('patch', 'advisory_published', { cve: '', severity: null }))).toBe(
      'cve, severity',
    )
  })

  it('says so outright when there was no payload at all', () => {
    expect(describe(ev('patch', 'advisory_published', {}))).toBe('no payload')
    expect(describe(ev('patch', 'advisory_published'))).toBe('no payload')
  })
})

// The same promise for the pairs this console *does* know, which is where it
// was quietly broken: the sentences interpolate payload fields, and a field the
// agent stopped sending left the console rendering its own punctuation. A
// beacon read as " stopped" and a schedule as " () triggered ", which look like
// a rendering fault rather than like a payload nothing could be read from.
group('a known event whose payload is missing what the sentence needs', () => {
  it.each([
    ['beacon.service_down', ev('beacon', 'service_down', { unit: 'nginx.service' })],
    ['beacon.file_changed', ev('beacon', 'file_changed', { sha: 'abc' })],
    ['beacon.disk_high', ev('beacon', 'disk_high', { mount_point: '/' })],
    ['schedule.fired', ev('schedule', 'fired', { at: 'now' })],
    ['schedule.failed', ev('schedule', 'failed', { reason: 'boom' })],
    ['orchestration.started', ev('orchestration', 'started', { steps: 3 })],
    ['orchestration.step', ev('orchestration', 'step', { total: 2 })],
    ['orchestration.completed', ev('orchestration', 'completed', { status: 'failed' })],
    ['reactor.fired', ev('reactor', 'fired', { action: 'run' })],
    ['config.synced', ev('config', 'synced', { counts: {} })],
    ['job.returned', ev('job', 'returned', { targets: 4 })],
  ])('%s reads the payload instead of half a sentence', (_pair, event) => {
    const said = describe(event)

    expect(said).not.toBe('')
    // Every one of these falls through to the payload branch, so what comes
    // back names a field the controlplane actually sent.
    expect(said).toContain('=')
  })

  // Nothing anywhere in the union may come back blank. The sweep is here rather
  // than as eleven more cases because the failure is silent in every one of
  // them: an event whose detail is '' still renders a row, and an operator
  // scanning the feed sees a line with no reading on it.
  it('never answers with nothing, for any pair, with any payload', () => {
    const pairs = [
      ['agent', 'registered'],
      ['agent', 'online'],
      ['agent', 'offline'],
      ['agent', 'deregistered'],
      ['state', 'result'],
      ['job', 'returned'],
      ['beacon', 'agent_booted'],
      ['beacon', 'file_changed'],
      ['beacon', 'service_down'],
      ['beacon', 'service_up'],
      ['beacon', 'disk_high'],
      ['config', 'synced'],
      ['config', 'sync_failed'],
      ['schedule', 'fired'],
      ['schedule', 'failed'],
      ['orchestration', 'started'],
      ['orchestration', 'step'],
      ['orchestration', 'completed'],
      ['reactor', 'fired'],
      ['reactor', 'unheard_of'],
      ['brand_new', 'thing'],
    ] as const
    const payloads: (Record<string, unknown> | undefined)[] = [
      undefined,
      {},
      { status: '' },
      { error: null },
      { result: '   ' },
    ]

    for (const [category, name] of pairs) {
      for (const data of payloads) {
        const said = describe(ev(category, name, data))
        expect(said.trim(), `${category}.${name} with ${JSON.stringify(data)}`).not.toBe('')
      }
    }
  })
})

group('the sentences this console does know', () => {
  it('reads a beacon as a beacon', () => {
    expect(describe(ev('beacon', 'service_down', { service: 'nginx' }))).toBe('nginx stopped')
    expect(describe(ev('beacon', 'file_changed', { path: '/etc/hosts' }))).toBe('/etc/hosts')
  })

  // A converge report's summary line is the one line of it worth a table cell,
  // wherever in the body it sits - a partial converge can open with a note.
  it('leads a converge with its summary', () => {
    const report = 'beacons: 2 configured\nsummary: 1 changed, 0 failed, 12 unchanged'

    expect(describe(ev('state', 'result', { result: report }))).toBe(
      '1 changed, 0 failed, 12 unchanged',
    )
  })

  it('reads a converge that said nothing as converged', () => {
    expect(describe(ev('state', 'result', {}))).toBe('converged')
  })

  // The cell and the tooltip both hold the whole string, and an event's `result`
  // can be a command's stdout measured in megabytes. Cut, and said to have been
  // cut: a sentence that simply stops is indistinguishable from one the
  // controlplane truncated.
  it('cuts a detail too long for a row and says it did', () => {
    const said = describe(ev('job', 'returned', { result: 'x'.repeat(5_000) }))

    expect(said.length).toBeLessThan(400)
    expect(said).toContain('more')
  })
})

group('a payload value as text', () => {
  // `String({})` is "[object Object]", which is the console reporting its own
  // implementation instead of what the controlplane sent - and it landed in the
  // detail column of every unrecognised event carrying a nested field.
  it('serialises an object rather than naming its type', () => {
    expect(text({ tally: 2 })).toBe('{"tally":2}')
    expect(text([1, 2])).toBe('[1,2]')
  })

  it('tells an absent field from a falsy one', () => {
    expect(text(undefined)).toBe('')
    expect(text(null)).toBe('')
    expect(text(0)).toBe('0')
    expect(text(false)).toBe('false')
  })

  // The payload is not ours, and JSON.stringify throws on a cycle. A throw here
  // is a blank page where the feed was.
  it('survives a value that cannot be serialised', () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic

    expect(text(cyclic)).toBe('')
  })
})

group('the outcome badge', () => {
  // The controlplane's own verdict outranks the word: a step reporting
  // "succeeded" beside an error string is a failure, and reading it as a
  // success is the one mistake this must not make.
  it('leads with the failure when the event carries one', () => {
    expect(outcome(ev('job', 'returned', { status: 'succeeded', error: 'exit 1' }))).toEqual({
      label: 'failed',
      variant: 'error',
    })
  })

  // A status word this console has never heard of keeps its word and loses its
  // colour, rather than borrowing the pill of a deliberate all-clear.
  it('shows an unknown status as itself, untinted', () => {
    expect(outcome(ev('job', 'returned', { status: 'quarantined' }))).toEqual({
      label: 'quarantined',
      variant: 'outline',
    })
  })

  it('has no badge for an event that carries no outcome', () => {
    expect(outcome(ev('agent', 'online', {}))).toBeUndefined()
  })
})

group('the one line of a report', () => {
  // Walked rather than split, so these pin that the walk reads the body the
  // way the split did: blank lines skipped, the summary preferred wherever it
  // sits and matched without regard to case, the first line otherwise.
  it('prefers the summary wherever it sits', () => {
    expect(reportLine('\n  \nnote: partial\nSUMMARY:  2 changed\nsummary: later')).toBe('2 changed')
  })

  it('falls back to the first non-blank line', () => {
    expect(reportLine('\n\n  \nfirst\nsecond\n')).toBe('first')
  })

  // An indented summary is not the report's summary line, as before.
  it('does not take an indented summary', () => {
    expect(reportLine('output\n  summary: nested')).toBe('output')
  })

  it('answers nothing for a blank body', () => {
    expect(reportLine('')).toBe('')
    expect(reportLine('\n \n')).toBe('')
  })
})

group('describing the same event twice', () => {
  // Remembered per event object, since the table asks again on every remount.
  // Two objects with the same id are still two events as far as the cache is
  // concerned - it is keyed on identity, never on the id.
  it('answers the same sentence, and keys on the object rather than the id', () => {
    const first = ev('beacon', 'service_down', { service: 'nginx' })
    const second = ev('beacon', 'service_down', { service: 'sshd' })

    expect(describe(first)).toBe('nginx stopped')
    expect(describe(first)).toBe('nginx stopped')
    expect(describe(second)).toBe('sshd stopped')
  })
})
