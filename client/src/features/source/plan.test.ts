import { describe, expect, it } from 'vitest'

import type { PlanAgent, PlanReport, PlanResource } from '@/lib/api/types'
import {
  changeSummary,
  orderedChanges,
  planHeadline,
  planIsClean,
  planMarker,
  planVerdict,
  shortSha,
} from './plan'

// An action from a controlplane newer than this build. konfig converges sixteen
// resource kinds and reports create/update/delete/no-op per resource per host,
// so the set of verbs on the wire is not frozen by the union in lib/api/types -
// it is frozen by whichever build is answering. The cast is the premise of every
// test below that uses it: at runtime this is just a string in a JSON body.
const UNKNOWN = 'rotated' as PlanResource['action']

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

  // "0 of 0 agents would change" is true and reads as a green light. A plan is
  // what a pull-request gate is staked on, so a fleet the plan never looked at
  // has to say so rather than report the same sentence a converged fleet does.
  it('does not report an empty fleet as a plan', () => {
    const empty = planHeadline(report({ matched: 0, changed: 0 }))

    expect(empty).toBe('no agents to plan against')
    expect(empty).not.toContain('would change')
  })
})

// The verdict is the reading the panel renders its tick, its badge and its
// sentence from, so this is where "no changes" is kept away from every answer
// that merely looks like it.
describe('planVerdict', () => {
  it('is clean only for a fleet that was compared and matched', () => {
    expect(planVerdict(report())).toBe('clean')
  })

  it('is not clean when there is nothing to compare against', () => {
    expect(planVerdict(report({ matched: 0 }))).toBe('no-agents')
  })

  it('separates "could not tell" from "would change"', () => {
    expect(planVerdict(report({ changed: 2 }))).toBe('changes')
    expect(planVerdict(report({ no_baseline: 1 }))).toBe('incomplete')
    // The worse of the two answers wins: a plan that changed two agents and
    // could not answer for a third is not a plan anyone should read as
    // complete.
    expect(planVerdict(report({ changed: 2, no_baseline: 1 }))).toBe('incomplete')
  })

  // The counts are a summary and `agents` is the evidence. They agree today
  // because one pass produces both; a build whose summary drifted must not be
  // able to claim a clean plan while listing changes underneath it.
  it('trusts the evidence over the summary', () => {
    const contradictory = report({
      changed: 0,
      no_baseline: 0,
      agents: [agent({ changes: [{ id: 'file.motd', action: 'changed' }] })],
    })

    expect(planVerdict(contradictory)).toBe('changes')
    expect(planIsClean(contradictory)).toBe(false)
  })

  it('reports an agent that could not be rendered as incomplete', () => {
    const failed = report({ agents: [agent({ error: 'never converged' })] })

    expect(planVerdict(failed)).toBe('incomplete')
  })

  // The case this whole file exists for: an action nobody here has heard of is
  // still a change, and must never fall through to the reading that says a
  // branch is safe to merge.
  it('does not read an unknown action as no changes', () => {
    const unknown = report({
      changed: 0,
      agents: [agent({ changes: [{ id: 'cronjob.backup', action: UNKNOWN }] })],
    })

    expect(planVerdict(unknown)).toBe('changes')
    expect(planIsClean(unknown)).toBe(false)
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

  // The mapping is total, and the unknown case is not '~'. Drawing a verb this
  // build cannot describe as a modification is the console asserting something
  // about a resource on somebody's host that nobody told it.
  it('draws an action it does not know as unknown', () => {
    expect(planMarker(UNKNOWN)).toBe('?')
    expect(planMarker('')).toBe('?')
    expect(planMarker(UNKNOWN)).not.toBe(planMarker('changed'))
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

  // Nothing is lost from the list either, and an action with no known place in
  // the order sorts after the ones that have one rather than disappearing.
  it('keeps an action it does not know, last', () => {
    const planned = agent({
      changes: [
        { id: 'cronjob.backup', action: UNKNOWN },
        { id: 'file.motd', action: 'removed' },
        { id: 'package.curl', action: 'added' },
      ],
    })

    expect(orderedChanges(planned).map((c) => c.id)).toEqual([
      'package.curl',
      'file.motd',
      'cronjob.backup',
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

  // The summary is the line that gets read, so a verb it cannot name must not
  // be a verb it drops: counting only the three known actions reported "1
  // added" for an agent with five changes, which is a smaller change than the
  // list two lines below it shows.
  it('counts an action it does not know rather than dropping it', () => {
    const planned = agent({
      changes: [
        { id: 'file.a', action: 'added' },
        { id: 'cronjob.backup', action: UNKNOWN },
        { id: 'cronjob.rotate', action: UNKNOWN },
      ],
    })

    expect(changeSummary(planned)).toBe('1 added, 2 rotated')
  })
})
