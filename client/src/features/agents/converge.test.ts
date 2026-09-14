import { describe, expect, it } from 'vitest'
import {
  convergeOutcome,
  isNoopConverge,
  isNoopEvent,
  isNoopTask,
  parseConvergeSummary,
  taskOutcome,
} from './converge'
import type { FleetEvent, Task } from '@/lib/api/types'

const task = (fields: Partial<Task>): Task => ({
  id: 't1',
  agent_id: 'a1',
  task_type: 'state',
  payload: {},
  status: 'completed',
  created_at: '2026-01-01T00:00:00Z',
  ...fields,
})

describe('parseConvergeSummary', () => {
  it('reads the four counts the agent emits', () => {
    expect(parseConvergeSummary('summary: 2 changed, 1 failed, 3 skipped, 9 unchanged')).toEqual({
      changed: 2,
      failed: 1,
      skipped: 3,
      unchanged: 9,
    })
  })

  // Task history holds these, and dropping to "no summary" would make every
  // historical converge unreadable rather than just less detailed.
  it('still reads a report from before skipped was counted separately', () => {
    expect(parseConvergeSummary('summary: 1 changed, 0 failed, 12 unchanged')).toEqual({
      changed: 1,
      failed: 0,
      skipped: 0,
      unchanged: 12,
    })
  })

  it('is undefined when there is no summary line at all', () => {
    expect(
      parseConvergeSummary('no-op: desired state unchanged since last converge (fast path)'),
    ).toBeUndefined()
    expect(parseConvergeSummary('')).toBeUndefined()
  })
})

describe('isNoopConverge', () => {
  it('is quiet only when nothing changed and nothing failed', () => {
    expect(isNoopConverge('summary: 0 changed, 0 failed, 0 skipped, 12 unchanged')).toBe(true)
    expect(isNoopConverge('summary: 1 changed, 0 failed, 0 skipped, 11 unchanged')).toBe(false)
    expect(isNoopConverge('summary: 0 changed, 1 failed, 0 skipped, 11 unchanged')).toBe(false)
  })

  it('recognises the fast path and a beacons-only report', () => {
    expect(isNoopConverge('no-op: desired state unchanged since last converge (fast path)')).toBe(
      true,
    )
    expect(isNoopConverge('beacons: 2 configured')).toBe(true)
  })

  // A skip is the one verdict the product is explicit about: an unchanged
  // resource was checked and already right, a skipped one was never looked at.
  // internal/agent/state.go keeps skipped non-zero only when something failed,
  // so this shape cannot be emitted today - which is exactly why it is pinned.
  // If it ever is emitted, hiding it would tell an operator a host matched its
  // desired state when three of its resources were never visited.
  it('never hides a converge that skipped a resource', () => {
    expect(isNoopConverge('summary: 0 changed, 0 failed, 3 skipped, 9 unchanged')).toBe(false)
    expect(isNoopConverge('summary: 0 changed, 1 failed, 3 skipped, 9 unchanged')).toBe(false)
  })

  // A satisfied guard (`creates`, `unless`, `only_if`) is the other half of that
  // distinction, and it goes the other way: internal/agent/command.go reports it
  // as an unchanged no-op and never as a skip, so a converge that did nothing
  // because every guard held is quiet and is meant to be hidden.
  it('is quiet for a converge whose guards all held', () => {
    const guarded = [
      'summary: 0 changed, 0 failed, 0 skipped, 2 unchanged',
      'command.migrate: unchanged (creates exists)',
      'command.reload: unchanged (unless)',
    ].join('\n')

    expect(isNoopConverge(guarded)).toBe(true)
  })

  // The mapping has to be total, and its unknown case has to be the visible
  // one. A report shape this console has never read is not evidence of a quiet
  // run, and falling through to "quiet" would hide a converge on the strength
  // of a line nobody parsed.
  it('leaves every shape it does not recognise visible', () => {
    const unknown = [
      'summary: partial',
      'no-operation required',
      'beacons: some configured',
      'error: could not reach the package manager',
      'changed 0 failed 0 unchanged 12',
      '{"changed":0,"failed":0}',
      '  ',
    ]

    for (const body of unknown) expect(isNoopConverge(body)).toBe(false)
  })

  // The verdict outranks the body: a run that died before reporting has no
  // summary at all and must stay visible.
  it('never hides a run that failed, whatever the text says', () => {
    expect(isNoopConverge('summary: 0 changed, 0 failed, 0 skipped, 12 unchanged', true)).toBe(
      false,
    )
    expect(isNoopConverge('')).toBe(false)
    expect(isNoopConverge('some command output')).toBe(false)
  })
})

describe('isNoopTask', () => {
  it('only ever hides a completed state task', () => {
    const quiet = 'summary: 0 changed, 0 failed, 0 skipped, 4 unchanged'

    expect(isNoopTask(task({ result: quiet }))).toBe(true)
    expect(isNoopTask(task({ result: quiet, status: 'running' }))).toBe(false)
    expect(isNoopTask(task({ result: quiet, task_type: 'command' }))).toBe(false)
    expect(isNoopTask(task({ result: quiet, error: 'the agent went away' }))).toBe(false)
  })
})

// The regression this exists for: a converge that failed one resource out of
// thirty-four showed the one-line count and nothing else, so the console had a
// failure with no detail while the detail sat in `result` unread.
describe('taskOutcome', () => {
  it('keeps the report of a converge that failed, and headlines it with the failure', () => {
    const report = [
      'summary: 1 changed, 1 failed, 0 skipped, 32 unchanged',
      'package.nginx: applied',
      'service.broken: failed (unit not found)',
      'file.motd: unchanged',
    ].join('\n')

    expect(
      taskOutcome(task({ status: 'failed', error: '1 of 34 resource(s) failed', result: report })),
    ).toEqual({ body: report, headline: '1 of 34 resource(s) failed' })
  })

  // Nothing in `result`, so the error is the only thing there is to show;
  // repeating it above itself would say the same line twice.
  it('does not headline a run that never reported', () => {
    expect(taskOutcome(task({ status: 'failed', error: 'the agent went away' }))).toEqual({
      body: 'the agent went away',
      headline: '',
    })
  })

  // A dispatched task that no agent has picked up yet, and one the agent is
  // still running, carry neither half. Both are in-flight states of the *data*
  // rather than of the request, and the surfaces that read this have to be able
  // to tell "nothing reported yet" from "reported nothing".
  it('has nothing to report for a task that has not reported', () => {
    expect(taskOutcome(task({ status: 'pending' }))).toEqual({ body: '', headline: '' })
    expect(taskOutcome(task({ status: 'running' }))).toEqual({ body: '', headline: '' })
  })

  it('leaves a converge that succeeded exactly as it was', () => {
    const report = 'summary: 0 changed, 0 failed, 0 skipped, 4 unchanged\nfile.motd: unchanged'

    expect(taskOutcome(task({ result: report }))).toEqual({ body: report, headline: '' })
  })

  // A command's error is its failure and its result is whatever it printed
  // before dying, so there the failure is still what to lead with.
  it('puts a shell task the other way round', () => {
    expect(
      taskOutcome(
        task({ task_type: 'shell', status: 'failed', error: 'exit status 1', result: 'partial' }),
      ),
    ).toEqual({ body: 'exit status 1', headline: '' })
  })
})

// The surfaces that hold a converge's two halves without holding a Task: a
// job's per-agent result and an event's data. Both copy `result`/`error` off
// the task, so both split the same way.
describe('convergeOutcome', () => {
  const report = [
    'summary: 1 changed, 1 failed, 0 skipped, 32 unchanged',
    'package.nginx: applied',
    'service.broken: failed (unit not found)',
  ].join('\n')

  it('splits a converge report from the failure counting it', () => {
    expect(convergeOutcome(report, '1 of 34 resource(s) failed')).toEqual({
      body: report,
      headline: '1 of 34 resource(s) failed',
    })
  })

  // Stdout is not a report: headlining it with the exit status would hand a
  // per-resource renderer a body that has no resources in it.
  it('leaves a command that failed led by its error', () => {
    expect(convergeOutcome('bind: address already in use', 'exit status 1')).toEqual({
      body: 'exit status 1',
      headline: '',
    })
  })

  it('has nothing to split when only one half arrived', () => {
    expect(convergeOutcome(report, '')).toEqual({ body: report, headline: '' })
    expect(convergeOutcome('', 'agent offline')).toEqual({ body: 'agent offline', headline: '' })
    expect(convergeOutcome('', '')).toEqual({ body: '', headline: '' })
  })

  // The property the whole split has to have, across every shape of the two
  // halves: whatever else it decides, it never drops the failure. The worst
  // outcome this function can have is a failed converge that reads as a clean
  // one, so the failure is asserted to survive as the body or as the headline
  // rather than each case being spot-checked by hand.
  it('never drops the failure, whichever half carries the report', () => {
    const bodies = [
      '',
      report,
      'no-op: desired state unchanged since last converge (fast path)',
      'beacons: 2 configured',
      'bind: address already in use',
      'summary: 0 changed, 0 failed, 0 skipped, 12 unchanged',
    ]

    for (const body of bodies) {
      const failure = 'exit status 1'
      const outcome = convergeOutcome(body, failure)
      expect(
        outcome.headline === failure || outcome.body === failure,
        `the failure vanished for result ${JSON.stringify(body)}`,
      ).toBe(true)
    }
  })
})

// The events feed reads a converge out of an event's data rather than a task's
// fields, and its hide-no-ops filter is the one that decides whether a run is
// ever seen. Every branch is pinned because the failure mode is silent: an
// event wrongly called quiet is not a wrong label on screen, it is a row that
// is not on screen at all.
describe('isNoopEvent', () => {
  const event = (fields: Partial<FleetEvent>): FleetEvent => ({
    id: 'e1',
    category: 'state',
    name: 'result',
    timestamp: '2026-01-01T00:00:00Z',
    ...fields,
  })

  const quiet = 'summary: 0 changed, 0 failed, 0 skipped, 12 unchanged'

  it('only reads the two event shapes that carry a converge report', () => {
    expect(isNoopEvent(event({ data: { result: quiet } }))).toBe(true)
    expect(isNoopEvent(event({ category: 'job', name: 'returned', data: { result: quiet } }))).toBe(
      true,
    )

    // Same body, but these events are not converge reports, so there is no
    // report to call quiet and nothing to hide.
    expect(
      isNoopEvent(event({ category: 'state', name: 'dispatched', data: { result: quiet } })),
    ).toBe(false)
    expect(isNoopEvent(event({ category: 'agent', name: 'result', data: { result: quiet } }))).toBe(
      false,
    )
  })

  // The verdict off the event outranks its text, twice over: an `error` field
  // and a failed `status` each mean the run is worth seeing whatever the report
  // says about it.
  it('never hides a run the event says failed', () => {
    expect(
      isNoopEvent(event({ data: { result: quiet, error: '1 of 34 resource(s) failed' } })),
    ).toBe(false)
    expect(isNoopEvent(event({ data: { result: quiet, status: 'failed' } }))).toBe(false)
  })

  // An event carrying no data at all, or data with neither half, is not
  // evidence of a quiet run.
  it('never hides an event that reported nothing', () => {
    expect(isNoopEvent(event({}))).toBe(false)
    expect(isNoopEvent(event({ data: {} }))).toBe(false)
    expect(isNoopEvent(event({ data: { result: null, error: null } }))).toBe(false)
  })

  it('hides the fast path and a beacons-only report, and nothing it cannot read', () => {
    expect(
      isNoopEvent(
        event({
          data: { result: 'no-op: desired state unchanged since last converge (fast path)' },
        }),
      ),
    ).toBe(true)
    expect(isNoopEvent(event({ data: { result: 'beacons: 2 configured' } }))).toBe(true)
    expect(isNoopEvent(event({ data: { result: 'a shape this console has never read' } }))).toBe(
      false,
    )
  })

  // The distinction the feed turns on: a guard that held is an unchanged no-op
  // and is hidden, a skipped resource is a converge that did not look and stays
  // visible. Conflating them misreports what happened on the machine.
  it('separates a satisfied guard from a skip', () => {
    expect(
      isNoopEvent(
        event({
          data: {
            result:
              'summary: 0 changed, 0 failed, 0 skipped, 2 unchanged\ncommand.migrate: unchanged (creates exists)',
          },
        }),
      ),
    ).toBe(true)
    expect(
      isNoopEvent(
        event({
          data: {
            result:
              'summary: 0 changed, 0 failed, 2 skipped, 2 unchanged\nfile.b: skipped (requisite file.a was skipped)',
          },
        }),
      ),
    ).toBe(false)
  })

  // A number, a boolean or an object in `result` is stringified rather than
  // dropped, and none of those shapes parses as a quiet report.
  it('does not hide a report that is not a string', () => {
    expect(isNoopEvent(event({ data: { result: 0 } }))).toBe(false)
    expect(isNoopEvent(event({ data: { result: { changed: 0, failed: 0 } } }))).toBe(false)
  })
})
