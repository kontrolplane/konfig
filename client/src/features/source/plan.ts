// What a plan means, separately from how it renders.
//
// A plan is read to decide whether a commit is safe to merge, so the words it
// is summarised in are load-bearing: "no changes" and "we could not tell" are
// different answers and only one of them is a green light. The arithmetic lives
// here with its own tests, the way the rest of the console tests what it claims.

import type { PlanAgent, PlanReport, PlanResource } from '@/lib/api/types'

// The three actions this build knows, as a value and not only as a type.
// `PlanResource['action']` makes a switch total at compile time and says
// nothing about what a newer controlplane sends over the wire, which is the
// case that matters: konfig converges sixteen resource kinds and the verbs it
// reports them with can grow.
const ACTIONS = ['added', 'removed', 'changed'] as const

// The marker each action is written with, matching `konfig plan` in the CLI so
// a plan read in the console and the same plan read in CI look alike.
//
// The parameter is a plain string rather than the union, so that an action this
// build has never heard of is a value this function has to answer for instead
// of a case the compiler pretends cannot happen. It answers '?': the previous
// `default` returned '~', so an unknown verb was drawn as a modification -
// which is a claim about a resource nobody here can make. '?' is the one marker
// that cannot be mistaken for a reading of the change.
export function planMarker(action: string): string {
  switch (action) {
    case 'added':
      return '+'
    case 'removed':
      return '-'
    case 'changed':
      return '~'
    default:
      return '?'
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
  // Not "0 of 0 agents would change", which is arithmetically true and reads as
  // a green light. `matched` counts the organisation's agents, so zero means
  // there was nothing for the ref to be compared against at all - and a plan
  // used as a pull-request gate that answers "no changes" for a fleet it never
  // looked at passes every branch until the first host enrols.
  if (report.matched === 0) return 'no agents to plan against'

  const changed = `${report.changed} of ${report.matched} agent${report.matched === 1 ? '' : 's'} would change`
  if (report.no_baseline === 0) return changed
  return `${changed}; ${report.no_baseline} could not be planned`
}

// What the plan actually says, as one of four answers rather than as a boolean.
//
// A boolean had room for two of them ("clean" and "not clean") and the page was
// therefore reporting three different situations with the same tick: a fleet
// that is converged, a fleet the plan could not answer for, and a fleet with no
// agents in it. Only the first is a green light.
export type PlanVerdict =
  // Every matched agent is already converged to this ref.
  | 'clean'
  // At least one agent would change.
  | 'changes'
  // At least one agent could not be planned, so the answer is partial. Never
  // folded into 'changes' or 'clean': "we could not tell" is its own reading.
  | 'incomplete'
  // Nothing was compared, because no agent matched. Not a clean plan.
  | 'no-agents'

export function planVerdict(report: PlanReport): PlanVerdict {
  const reporting = report.agents.filter((agent) => agent.error || agent.changes.length > 0)

  // Both the counts and the list are read, and the worse of the two wins.
  // The controlplane computes them in one pass, so today they agree - but the
  // counts are a summary and `agents` is the evidence, and a build whose
  // summary drifted from its own evidence must not be able to claim a clean
  // plan while listing changed resources underneath it. Rejected: trusting
  // `changed`/`no_baseline` alone, which is what made that possible.
  if (report.no_baseline > 0 || reporting.some((agent) => agent.error)) return 'incomplete'
  if (report.changed > 0 || reporting.length > 0) return 'changes'
  if (report.matched === 0) return 'no-agents'
  return 'clean'
}

// Whether the plan is a green light: nothing would change and nothing failed to
// render. This is the console's version of `konfig plan`'s exit status, and it
// is deliberately the same rule - a plan that cannot answer for an agent does
// not get to claim the fleet is converged.
export function planIsClean(report: PlanReport): boolean {
  return planVerdict(report) === 'clean'
}

// One agent's changes, additions first, then removals, then modifications, and
// alphabetically within each: a reviewer scanning two plans of the same branch
// should see the same order both times.
//
// The `?? 3` below is not dead code the types make unreachable: an action from
// a newer controlplane has no entry here, and it sorts after the three that do
// rather than being dropped from the list.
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
//
// Every action in the agent's changes is counted, including one this build does
// not know. The loop used to run over the three known verbs only, so an agent
// with one addition and four changes of a newer kind summarised as "1 added" -
// a smaller change than the plan reports two lines below it, and the summary is
// the line that gets read. An unknown verb is named as it arrived; guessing
// which of the three it resembles would be inventing the finding.
export function changeSummary(agent: PlanAgent): string {
  const counts = new Map<string, number>()
  for (const change of agent.changes) {
    counts.set(change.action, (counts.get(change.action) ?? 0) + 1)
  }
  const parts: string[] = []
  for (const action of ACTIONS) {
    const count = counts.get(action)
    if (count) parts.push(`${count} ${action}`)
    counts.delete(action)
  }
  // Sorted, for the same reason orderedChanges sorts: two reads of one plan
  // must produce the same sentence.
  for (const action of [...counts.keys()].sort()) {
    parts.push(`${counts.get(action)} ${action}`)
  }
  return parts.join(', ')
}
