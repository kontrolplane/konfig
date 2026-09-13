import { describe, expect, it } from 'vitest'

import type { PlanAgent, PlanReport } from '@/lib/api/types'
import {
  changeCounts,
  changeTotals,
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

// The case the separate count exists for: an agent whose state could not be
// rendered from the ref is not an agent with nothing to do, and a headline that
// quietly dropped it would report a cleaner plan than the plan is.
describe('planHeadline', () => {
  it('reads as a count of the fleet', () => {
    expect(planHeadline(report({ changed: 3 }))).toBe('3 of 10 agents would change')
    expect(planHeadline(report({ matched: 1, changed: 1 }))).toBe('1 of 1 agent would change')
  })

  it('says so when an agent could not be planned', () => {
    expect(planHeadline(report({ changed: 0, no_baseline: 2 }))).toBe(
      '0 of 10 agents would change; 2 could not be planned',
    )
  })
})

describe('planIsClean', () => {
  // The one worth being explicit about: "we could not tell" must not read as
  // "converged", which is the same rule konfig plan's exit status follows.
  it('is a green light only when nothing changes and nothing failed', () => {
    expect(planIsClean(report())).toBe(true)
    expect(planIsClean(report({ changed: 1 }))).toBe(false)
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

describe('changeCounts', () => {
  it('counts by action, with a zero for what is not there', () => {
    expect(
      changeCounts([
        { id: 'file.a', action: 'added' },
        { id: 'file.b', action: 'added' },
        { id: 'service.c', action: 'changed' },
      ]),
    ).toEqual({ added: 2, removed: 0, changed: 1 })
  })

  it('is all zeroes for an agent with no changes', () => {
    expect(changeCounts(agent().changes)).toEqual({ added: 0, removed: 0, changed: 0 })
  })
})

// The totals exist because the headline counts agents: a plan that deletes forty
// files across twelve hosts and a plan that touches one comment both read as "N
// of M agents would change", so the removals have to be counted in resources.
describe('changeTotals', () => {
  it("sums every agent's changes, not the agents", () => {
    const planned = report({
      changed: 2,
      agents: [
        agent({
          agent_id: 'web-01',
          changes: [
            { id: 'file.a', action: 'removed' },
            { id: 'file.b', action: 'removed' },
          ],
        }),
        agent({
          agent_id: 'web-02',
          changes: [
            { id: 'file.a', action: 'removed' },
            { id: 'package.curl', action: 'added' },
          ],
        }),
      ],
    })
    expect(changeTotals(planned)).toEqual({ added: 1, removed: 3, changed: 0 })
  })

  it('is all zeroes for a clean plan', () => {
    expect(changeTotals(report({ agents: [agent()] }))).toEqual({
      added: 0,
      removed: 0,
      changed: 0,
    })
  })
})
