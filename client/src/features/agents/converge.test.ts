import { describe, expect, it } from 'vitest'
import { isNoopConverge, isNoopTask, parseConvergeSummary } from './converge'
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
