import type { Orchestration, Schedule, ScheduleKind } from '@/lib/api/types'

// What a schedule fires when its cron matches: the orchestration by name where
// we know it (falling back to its id), else the function it runs on the agents
// its selector matches.
//
// Takes either the orchestrations array or a name index built once with
// orchestrationNames. The array form is a linear `find` per call, which is
// fine for one schedule and quadratic for a list: the schedules table resolved
// every row's target against every orchestration, twice per row (the cell and
// the search haystack), on every render and every keystroke.
export function scheduleTarget(
  schedule: Schedule,
  orchestrations?: Orchestration[] | ReadonlyMap<string, string>,
): string {
  if (schedule.kind === 'orchestration') {
    const id = schedule.target.orchestration_id ?? ''
    if (orchestrations === undefined || Array.isArray(orchestrations))
      return orchestrations?.find((o) => o.id === id)?.name ?? id
    return orchestrations.get(id) ?? id
  }
  return schedule.target.function ?? ''
}

// id -> name for every orchestration, for resolving many schedules' targets in
// one pass. First occurrence wins, matching `find` in the array form, so the
// two can never answer differently for a duplicated id.
export function orchestrationNames(orchestrations?: Orchestration[]): ReadonlyMap<string, string> {
  const names = new Map<string, string>()
  for (const o of orchestrations ?? []) if (!names.has(o.id)) names.set(o.id, o.name)
  return names
}

// The two kinds the controlplane knows, as the values it actually sends
// (pkg/types.ScheduleKindRun / ScheduleKindOrchestration).
const KINDS: ScheduleKind[] = ['run', 'orchestration']

// The schedule's kind narrowed, or null for a value this console does not know.
//
// `kind` is a bare `string` on the wire - pkg/types.Schedule declares it that
// way, so the generated type does too - and every branch on this page was
// `kind === 'orchestration' ? … : …`, which reads anything unrecognised as a
// run. That is not a harmless default here. internal/controlplane/schedule.go
// switches on the same field with exactly two cases and no default, so a kind
// this console has never heard of is a schedule that claims its last_run_at and
// then does nothing at all: the controlplane logs "schedule firing" and falls
// out of the switch. Labelling it "function" put the console's word on an
// automation that fires nothing, on the one page an operator checks to find out
// whether their unattended work is running.
//
// Null rather than a third literal so a caller has to decide what to render;
// `'unknown'` would have been assignable to the same places the two real kinds
// are and would have gone out under a badge as if it were one of them.
export function scheduleKind(schedule: Schedule): ScheduleKind | null {
  return KINDS.includes(schedule.kind as ScheduleKind) ? (schedule.kind as ScheduleKind) : null
}

// What an unknown kind means for the operator, in the console's own words. Kept
// beside scheduleKind so the two cannot answer differently, and phrased as what
// the controlplane does rather than as a complaint about the value: the useful
// reading is "this fires nothing", not "this string is odd".
export const UNKNOWN_KIND_NOTE =
  'the controlplane sent a kind this console does not know, so what this schedule fires cannot be read. it may be newer than the console.'
