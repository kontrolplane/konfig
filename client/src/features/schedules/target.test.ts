import { describe, expect, it } from 'vitest'

import type { Agent, Orchestration, Schedule, Selector } from '@/lib/api/types'
import { agentsMatching } from '@/lib/selector'
import { orchestrationNames, scheduleKind, scheduleTarget, UNKNOWN_KIND_NOTE } from './schedule'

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

// `kind` is a bare `string` on the wire and every branch on these two pages used
// to be `kind === 'orchestration' ? … : …`, which reads anything unrecognised as
// a run. That is not a harmless default. internal/controlplane/schedule.go
// switches on the same field with exactly two cases and no default, so a kind
// this console has never heard of is a schedule that claims its last_run_at on
// the sweep and then falls out of the switch having fired nothing. Labelling it
// "function" put the console's own word on an automation that does nothing, on
// the page an operator opens to find out whether their unattended work is
// running.
describe('which kind a schedule is', () => {
  it('narrows the two kinds the controlplane sends', () => {
    expect(scheduleKind(schedule({ kind: 'run' }))).toBe('run')
    expect(scheduleKind(schedule({ kind: 'orchestration' }))).toBe('orchestration')
  })

  // Null and not a third literal: 'unknown' would have been assignable
  // everywhere the two real kinds are, so it could have gone out under a
  // secondary badge looking like one of them. Null forces the call site to
  // decide.
  it('answers null for anything else, rather than reading it as a run', () => {
    for (const kind of ['', 'orchestrations', 'Run', 'RUN', 'canary', 'converge', 'unknown']) {
      expect(scheduleKind(schedule({ kind })), kind).toBeNull()
    }
  })

  // Casing is not a near-miss to be forgiven here. pkg/types' constants are
  // lowercase and the controlplane's switch compares against them exactly, so a
  // schedule whose kind is 'Run' fires nothing - and accepting it as a run would
  // be the console describing a fan-out that never happens.
  it('does not accept a kind that differs only in case', () => {
    expect(scheduleKind(schedule({ kind: 'Orchestration' }))).toBeNull()
  })

  // The note says what the controlplane does with the value, not that the value
  // is odd: "fires nothing" is the operator's problem, "unrecognised enum" is
  // ours. It also never claims the schedule is broken, because the likelier
  // cause is a controlplane newer than the console serving it.
  it('explains an unknown kind as an unreadable target, not as a failure', () => {
    expect(UNKNOWN_KIND_NOTE).toContain('does not know')
    expect(UNKNOWN_KIND_NOTE).toContain('newer')
    expect(UNKNOWN_KIND_NOTE).not.toContain('error')
  })

  // scheduleTarget keeps its own answer for an unknown kind, and the two
  // functions disagreeing on purpose is worth pinning. scheduleTarget salvages
  // whatever the target holds so a populated function name is not thrown away;
  // scheduleKind refuses to label it. The list row shows both: the raw kind on
  // the badge and the salvaged value beside it.
  it('salvages the target while refusing to name the kind', () => {
    const odd = schedule({ kind: 'canary', target: { function: 'converge' } })

    expect(scheduleKind(odd)).toBeNull()
    expect(scheduleTarget(odd)).toBe('converge')
  })
})

// What a schedule's selector lands on. A run schedule with no selector reaches
// the console as `{requirements: null}` rather than as an absent field, because
// pkg/types.ScheduleTarget holds Selector by value and Go's `omitempty` does
// nothing to a struct - so this is the ordinary case, not the pathological one,
// and it has to mean what pkg/targeting.Matches means by it.
describe('the agents a schedule fires on', () => {
  const agent = (id: string, facts: Record<string, string>): Agent =>
    ({ id, name: id, facts }) as Agent

  const fleet = [agent('a-1', { role: 'web' }), agent('a-2', { role: 'db' })]

  // Every agent, and the console has to say that in words. pkg/targeting runs
  // `every` over the requirement list and an empty list is vacuously true, so an
  // empty selector is the widest selector there is - which is exactly why
  // SelectorCard spells it out instead of rendering a blank card. A blank there
  // reads as "no targeting information", and for something that fires unattended
  // the two readings are opposites.
  it('is the whole fleet for a selector with no requirements', () => {
    expect(agentsMatching({ requirements: [] }, fleet)).toHaveLength(2)
    expect(agentsMatching({ requirements: null } as unknown as Selector, fleet)).toHaveLength(2)
  })

  // And a half-written requirement is not the same thing as an absent one. A
  // requirement with no fact matches nothing server-side, so a malformed
  // selector narrows to zero rather than widening to everything: the console
  // must never round a broken selector up to "all machines".
  it('is nobody for a requirement that names no fact', () => {
    expect(
      agentsMatching({ requirements: [{ fact: '', operator: 'equals', value: 'web' }] }, fleet),
    ).toHaveLength(0)
  })
})

// The list resolves targets through a prebuilt id -> name index rather than a
// `find` per row. The two forms must agree on every case the array form pins
// above, including the fallback to the bare id and a duplicated id.
describe('what a schedule fires, through the name index', () => {
  const orchestrations = [
    orchestration('o-1', 'rolling-deploy'),
    orchestration('o-1', 'shadowed'),
    orchestration('o-2', 'canary'),
  ]
  const names = orchestrationNames(orchestrations)

  it.each([
    schedule({ kind: 'orchestration', target: { orchestration_id: 'o-1' } }),
    schedule({ kind: 'orchestration', target: { orchestration_id: 'o-gone' } }),
    schedule({ kind: 'orchestration', target: {} }),
    schedule({ kind: 'run', target: { function: 'converge' } }),
    schedule({ kind: 'something-new', target: { function: 'converge' } }),
  ])('answers as the array form does (%#)', (s) => {
    expect(scheduleTarget(s, names)).toBe(scheduleTarget(s, orchestrations))
  })

  it('keeps the first orchestration for a duplicated id, as find does', () => {
    expect(names.get('o-1')).toBe('rolling-deploy')
  })

  it('is empty without orchestrations', () => {
    expect(orchestrationNames(undefined).size).toBe(0)
  })
})
