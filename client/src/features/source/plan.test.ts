import { describe, expect, it } from 'vitest'

import type { PlanAgent, PlanReport } from '@/lib/api/types'
import {
  changeSummary,
  orderedChanges,
  planHeadline,
  planIsClean,
  planMarker,
  shortSha,
} from './plan'

const agent = (overrides: Partial<PlanAgent> = {}): PlanAgent => ({
  agent_id: 'web-01',
  changes: [],
  unchanged: 0,
  ...overrides,
})

const report = (overrides: Partial<PlanReport> = {}): PlanReport => ({
  ref: 'my-branch',
  sha: '0123456789abcdef',
  agents: [],
  matched: 10,
  changed: 0,
  no_baseline: 0,
  ...overrides,
})

describe('planHeadline', () => {
  it('reads as a count of the fleet', () => {
    expect(planHeadline(report({ changed: 3 }))).toBe('3 of 10 agents would change')
    expect(planHeadline(report({ matched: 1, changed: 1 }))).toBe('1 of 1 agent would change')
  })

  // The case the separate count exists for: an agent whose state could not be
  // rendered from the ref is not an agent with nothing to do, and a headline
  // that quietly dropped it would report a cleaner plan than the plan is.
  it('says so when an agent could not be planned', () => {
    expect(planHeadline(report({ changed: 0, no_baseline: 2 }))).toBe(
      '0 of 10 agents would change; 2 could not be planned',
    )
  })
})

describe('planIsClean', () => {
  it('is a green light only when nothing changes and nothing failed', () => {
    expect(planIsClean(report())).toBe(true)
    expect(planIsClean(report({ changed: 1 }))).toBe(false)
    // The one worth being explicit about: "we could not tell" must not read as
    // "converged", which is the same rule konfig plan's exit status follows.
    expect(planIsClean(report({ no_baseline: 1 }))).toBe(false)
  })
})

describe('planMarker', () => {
  it('matches the markers konfig plan prints', () => {
    expect(planMarker('added')).toBe('+')
    expect(planMarker('removed')).toBe('-')
    expect(planMarker('changed')).toBe('~')
  })
})

describe('shortSha', () => {
  it('abbreviates a full sha and passes a short one through', () => {
    expect(shortSha('0123456789abcdef')).toBe('0123456')
    expect(shortSha('abc')).toBe('abc')
    expect(shortSha('')).toBe('')
  })
})

describe('orderedChanges', () => {
  it('orders additions, then removals, then modifications, alphabetically within each', () => {
    const planned = agent({
      changes: [
        { id: 'service.nginx', action: 'changed' },
        { id: 'package.curl', action: 'added' },
        { id: 'file.motd', action: 'removed' },
        { id: 'file.app_config', action: 'added' },
      ],
    })
    expect(orderedChanges(planned).map((c) => c.id)).toEqual([
      'file.app_config',
      'package.curl',
      'file.motd',
      'service.nginx',
    ])
  })

  it('does not reorder the array the report owns', () => {
    const planned = agent({
      changes: [
        { id: 'b', action: 'changed' },
        { id: 'a', action: 'added' },
      ],
    })
    orderedChanges(planned)
    expect(planned.changes.map((c) => c.id)).toEqual(['b', 'a'])
  })
})

describe('changeSummary', () => {
  it('counts by action and names only what is there', () => {
    const planned = agent({
      changes: [
        { id: 'file.a', action: 'added' },
        { id: 'file.b', action: 'added' },
        { id: 'service.c', action: 'changed' },
      ],
    })
    expect(changeSummary(planned)).toBe('2 added, 1 changed')
  })

  it('is empty for an agent with no changes', () => {
    expect(changeSummary(agent())).toBe('')
  })
})
