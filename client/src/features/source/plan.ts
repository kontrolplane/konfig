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

// A one-line count per agent, for the row's summary: "2 added, 1 changed".
export function changeSummary(agent: PlanAgent): string {
  const counts = new Map<PlanResource['action'], number>()
  for (const change of agent.changes) {
    counts.set(change.action, (counts.get(change.action) ?? 0) + 1)
  }
  const parts: string[] = []
  for (const action of ['added', 'removed', 'changed'] as const) {
    const count = counts.get(action)
    if (count) parts.push(`${count} ${action}`)
  }
  return parts.join(', ')
}
