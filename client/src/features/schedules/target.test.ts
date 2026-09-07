import { describe, expect, it } from 'vitest'

import type { Orchestration, Schedule } from '@/lib/api/types'
import { scheduleTarget } from './schedule'

// A schedule row's most useful column is "what does this fire", and that column
// is assembled from two different shapes depending on the schedule's kind. The
// orchestration case needs a second query to be readable at all - the schedule
// carries only an id - so this has to stay correct while the orchestration list
// is absent, in flight, or simply does not contain the id any more.
//
// The failure this guards is a blank cell. A schedule whose target renders as
// empty string looks like a schedule that does nothing, on the one page whose
// purpose is telling an operator what fires unattended at 03:00.

const schedule = (fields: Partial<Schedule>): Schedule =>
  ({
    id: 's-1',
    name: 'nightly',
    cron: '0 3 * * *',
    kind: 'run',
    target: {},
    created_at: '2026-08-01T00:00:00Z',
    updated_at: '2026-08-01T00:00:00Z',
    ...fields,
  }) as Schedule

const orchestration = (id: string, name: string): Orchestration =>
  ({ id, name, steps: [], created_at: '', updated_at: '' }) as Orchestration

describe('what a schedule fires', () => {
  it('is the function name for a run schedule', () => {
    expect(scheduleTarget(schedule({ kind: 'run', target: { function: 'converge' } }))).toBe(
      'converge',
    )
  })

  it('is the orchestration name once the orchestrations are known', () => {
    const fired = scheduleTarget(
      schedule({ kind: 'orchestration', target: { orchestration_id: 'o-1' } }),
      [orchestration('o-2', 'database migration'), orchestration('o-1', 'rolling restart')],
    )

    expect(fired).toBe('rolling restart')
  })

  // The orchestration list is a query of its own, so on first paint it is
  // undefined. Falling back to the id keeps the cell populated with something an
  // operator can at least match against the orchestrations page, rather than
  // going blank and then filling in.
  it('falls back to the id while the orchestrations are still loading', () => {
    expect(
      scheduleTarget(schedule({ kind: 'orchestration', target: { orchestration_id: 'o-1' } })),
    ).toBe('o-1')
  })

  // The same fallback covers the state that outlives loading: a schedule left
  // pointing at an orchestration the git source no longer declares. The row
  // should show the dangling id, because that id is the thing the operator has
  // to go and fix in konfig.hcl.
  it('falls back to the id when no orchestration carries it', () => {
    expect(
      scheduleTarget(schedule({ kind: 'orchestration', target: { orchestration_id: 'o-gone' } }), [
        orchestration('o-1', 'rolling restart'),
      ]),
    ).toBe('o-gone')
  })

  it('falls back to the id when the orchestration list came back empty', () => {
    expect(
      scheduleTarget(schedule({ kind: 'orchestration', target: { orchestration_id: 'o-1' } }), []),
    ).toBe('o-1')
  })

  // Both halves of a malformed target: an orchestration schedule with no id and
  // a run schedule with no function. Neither should throw - the row still has to
  // render the rest of the schedule, including the cron that says when this
  // nothing happens.
  it('renders an empty target without throwing', () => {
    expect(scheduleTarget(schedule({ kind: 'orchestration', target: {} }), [])).toBe('')
    expect(scheduleTarget(schedule({ kind: 'run', target: {} }))).toBe('')
  })

  // `kind` is a bare string on the wire, so anything that is not exactly
  // 'orchestration' is read as a run. Worth pinning: an unknown kind resolving
  // through the orchestration branch would look up an id that is not there and
  // render the empty string, losing a function name that was present all along.
  it('reads any kind that is not an orchestration as a run', () => {
    expect(
      scheduleTarget(schedule({ kind: 'something-new', target: { function: 'converge' } }), [
        orchestration('o-1', 'rolling restart'),
      ]),
    ).toBe('converge')
  })
})
