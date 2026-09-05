import { describe, expect, it } from 'vitest'
import {
  convergeOutcome,
  isNoopConverge,
  isNoopTask,
  parseConvergeSummary,
  taskOutcome,
} from './converge'
import type { Task } from '@/lib/api/types'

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

  it('still reads a report from before skipped was counted separately', () => {
    // Task history holds these, and dropping to "no summary" would make every
    // historical converge unreadable rather than just less detailed.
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

  it('never hides a run that failed, whatever the text says', () => {
    // The verdict outranks the body: a run that died before reporting has no
    // summary at all and must stay visible.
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

describe('taskOutcome', () => {
  // The regression this exists for: a converge that failed one resource out of
  // thirty-four showed the one-line count and nothing else, so the console had
  // a failure with no detail while the detail sat in `result` unread.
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

  it('does not headline a run that never reported', () => {
    // Nothing in `result`, so the error is the only thing there is to show;
    // repeating it above itself would say the same line twice.
    expect(taskOutcome(task({ status: 'failed', error: 'the agent went away' }))).toEqual({
      body: 'the agent went away',
      headline: '',
    })
  })

  it('leaves a converge that succeeded exactly as it was', () => {
    const report = 'summary: 0 changed, 0 failed, 0 skipped, 4 unchanged\nfile.motd: unchanged'

    expect(taskOutcome(task({ result: report }))).toEqual({ body: report, headline: '' })
  })

  it('puts a shell task the other way round', () => {
    // A command's error is its failure and its result is whatever it printed
    // before dying, so there the failure is still what to lead with.
    expect(
      taskOutcome(
        task({ task_type: 'shell', status: 'failed', error: 'exit status 1', result: 'partial' }),
      ),
    ).toEqual({ body: 'exit status 1', headline: '' })
  })
})

describe('convergeOutcome', () => {
  // The surfaces that hold a converge's two halves without holding a Task: a
  // job's per-agent result and an event's data. Both copy `result`/`error` off
  // the task, so both split the same way.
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

  it('leaves a command that failed led by its error', () => {
    // Stdout is not a report: headlining it with the exit status would hand a
    // per-resource renderer a body that has no resources in it.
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
})
