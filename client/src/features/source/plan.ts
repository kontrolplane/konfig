// What a plan means, separately from how it renders.
//
// A plan is read to decide whether a commit is safe to merge, so the words it
// is summarised in are load-bearing: "no changes" and "we could not tell" are
// different answers and only one of them is a green light. The arithmetic lives
// here with its own tests, the way the rest of the console tests what it claims.

import type { PlanAgent, PlanReport, PlanResource } from '@/lib/api/types'

// The marker each action is written with, matching `konfig plan` in the CLI so
// a plan read in the console and the same plan read in CI look alike.
export function planMarker(action: PlanResource['action']): string {
  switch (action) {
    case 'added':
      return '+'
    case 'removed':
      return '-'
    default:
      return '~'
  }
}

// An abbreviated sha, with the full value kept for a title attribute. Anything
// shorter than a full sha is passed through rather than padded: a plan of a
// branch that has never synced has no sha at all.
export function shortSha(sha: string): string {
  return sha.length > 7 ? sha.slice(0, 7) : sha
}

// The headline, which is the whole plan for most readers.
//
// The two counts are kept apart deliberately. An agent whose state could not be
// rendered from the ref is not an agent with nothing to do - the ref would fail
// to converge there - and rolling it into "would change" or leaving it out of
// the sentence both read as a cleaner result than the plan actually is.
export function planHeadline(report: PlanReport): string {
  const changed = `${report.changed} of ${report.matched} agent${report.matched === 1 ? '' : 's'} would change`
  if (report.no_baseline === 0) return changed
  return `${changed}; ${report.no_baseline} could not be planned`
}

// Whether the plan is a green light: nothing would change and nothing failed to
// render. This is the console's version of `konfig plan`'s exit status, and it
// is deliberately the same rule - a plan that cannot answer for an agent does
// not get to claim the fleet is converged.
export function planIsClean(report: PlanReport): boolean {
  return report.changed === 0 && report.no_baseline === 0
}

// One agent's changes, additions first, then removals, then modifications, and
// alphabetically within each: a reviewer scanning two plans of the same branch
// should see the same order both times.
const ACTION_ORDER: Record<PlanResource['action'], number> = {
  added: 0,
  removed: 1,
  changed: 2,
}

export function orderedChanges(agent: PlanAgent): PlanResource[] {
  return [...agent.changes].sort((a, b) => {
    const byAction = (ACTION_ORDER[a.action] ?? 3) - (ACTION_ORDER[b.action] ?? 3)
    return byAction !== 0 ? byAction : a.id.localeCompare(b.id)
  })
}

// How many resources an action applies to. Ordered added, removed, changed, the
// same order the markers and the per-agent list are read in.
export type ChangeTotals = Record<PlanResource['action'], number>

export const ACTIONS = ['added', 'removed', 'changed'] as const

export function changeCounts(changes: PlanResource[]): ChangeTotals {
  const totals: ChangeTotals = { added: 0, removed: 0, changed: 0 }
  for (const change of changes) {
    if (change.action in totals) totals[change.action] += 1
  }
  return totals
}

// The whole plan counted in resources rather than in agents.
//
// planHeadline counts agents ("3 of 12 agents would change"), which is the wrong
// unit for the question a plan is read to answer. A commit that adds a comment
// to one file and a commit that deletes forty files across twelve hosts produce
// the same headline; the difference was only ever visible as `-` markers in the
// per-agent list, inside a scroll region, in the smallest type on the card. The
// destructive total is the number the merge decision turns on, so it is counted
// here and stated above the list.
export function changeTotals(report: PlanReport): ChangeTotals {
  const totals: ChangeTotals = { added: 0, removed: 0, changed: 0 }
  for (const agent of report.agents) {
    const counts = changeCounts(agent.changes)
    for (const action of ACTIONS) totals[action] += counts[action]
  }
  return totals
}
