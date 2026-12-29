import type { Task } from '@/lib/api/types'

// Collapsing a fleet dry run.
//
// `POST /profiles/{id}/test` fans a dry run out to every matching agent and
// nothing called it, because the answer it gives is unreadable raw: the operator
// scenario is "a PR is open, 43 hosts match, does this change 43 motd files or
// restart 43 nginxes", and a list of 43 near-identical reports does not answer
// it. Collapsing identical outcomes does.
//
// The grouping key is the resource plus what would happen to it, so "43 agents,
// file.motd, identical diff" is one row and the one host that differs is another
// row rather than a needle in a list.

export interface DryRunOutcome {
  // "<kind>.<name>", the id everything else uses.
  resource: string
  // What would happen, in the agent's own words ("would change", "unchanged").
  verdict: string
  // The diff, when the resource carries one. Identical diffs collapse together;
  // a host whose diff differs forms its own group, which is exactly the host
  // worth looking at.
  diff?: string
  agents: string[]
}

export interface DryRunSummary {
  // Agents whose dry run has returned.
  returned: number
  // Agents whose dry run failed outright.
  failed: string[]
  // Agents that answered with something this console could not read into a
  // single resource line, and the reason they are counted apart from `failed`
  // rather than folded into the outcomes.
  //
  // An agent upgrades on its own schedule, so a host can answer in a shape a
  // console built months earlier has never seen: a report whose every line is
  // unparseable, a terminal status this build does not know, an empty result
  // from a run that produced no report at all. Each of those used to contribute
  // zero outcomes while still counting as returned - so `outcomes.length === 0`
  // was reached with agents that had genuinely said something, and the caller
  // rendering "nothing would change: every resource is already in its desired
  // state" was telling an operator their fleet is in sync on the strength of an
  // answer nobody read. That is the one reading a dry run must never invent.
  unreadable: string[]
  // Outcomes, most-agents-first, problems before no-ops: a reader scanning from
  // the top sees what this would do before what it would not.
  outcomes: DryRunOutcome[]
}

// A report line: "<resource>: <verdict>", optionally followed by a diff.
//
// The kind may carry digits, which is not hypothetical tidiness: the sixteen
// kinds an agent converges today are all `[a-z_]+` (pkg/types/resource.go), but
// the pattern is matched against a report written by a *newer* agent than the
// console, and the first kind named `ipv6_route` or `s3_object` would have
// failed to match. A line that does not match is dropped, so that resource
// would simply have been absent from the summary - which reads as a host with
// nothing to do rather than as a console that could not read the answer.
const LINE = /^([a-z][a-z0-9_]*\.[^:]+):\s*(.*)$/

// The four line shapes pkg/diff emits: a hunk header, then context, removals
// and additions. An empty line in the diffed body arrives prefixed too, so a
// single space is a diff line and not blank filler.
function isDiffLine(line: string): boolean {
  return (
    line.startsWith('@@') || line.startsWith('+') || line.startsWith('-') || line.startsWith(' ')
  )
}

// The two statuses that mean "this agent has not answered yet", as an
// allowlist rather than a denylist of the terminal ones.
//
// It was written the other way - anything that is not `completed` or `failed`
// is still in flight - and that is the same totality bug as the pattern above,
// pointed at the wire's status field: a status this build has never heard of
// was read as "still running", so a fleet-wide run would sit at "3 of 43
// reported" forever and never show what it found. Unknown now counts as
// returned and lands in `unreadable`, which says the true thing: the host
// answered, and the console does not know what it said.
const IN_FLIGHT = new Set<string>(['pending', 'running'])

// summarise reads each agent's dry-run report and groups identical outcomes.
//
// The key is the resource *and* what would happen to it: two hosts where the
// same file would take different content are two rows, which is the whole point
// of aggregating rather than counting.
// Problems and changes sort first (see `rank`): a reader scanning from the top
// should see what this would do before what it would leave alone.
export function summarise(reports: { agentId: string; task?: Task }[]): DryRunSummary {
  const groups = new Map<string, DryRunOutcome>()
  const failed: string[] = []
  const unreadable: string[] = []
  let returned = 0

  for (const { agentId, task } of reports) {
    if (!task || IN_FLIGHT.has(task.status)) continue
    returned++

    if (task.status === 'failed' && !task.result) {
      failed.push(agentId)
      continue
    }

    const parsed = parseReport(task.result ?? '')
    // An agent that answered and said nothing this console could read. Counted
    // rather than dropped, for the reason `unreadable` exists at all: an empty
    // `outcomes` is what a caller renders as "every resource is already in its
    // desired state".
    if (parsed.length === 0) {
      unreadable.push(agentId)
      continue
    }

    for (const outcome of parsed) {
      // The separator is written as an escape, not as the raw byte it used to
      // be. Two NULs in the source made the whole module binary to git - no
      // reviewable diff on any change to this file - and they are invisible in
      // an editor, so the line read as three space-joined fields. Anyone
      // re-typing it would have used spaces, and a space-joined key collides:
      // "file.a" + "would change x" and "file.a would change" + "x" are one
      // key. Same bytes at runtime, and now the file is text.
      const key = `${outcome.resource}\u0000${outcome.verdict}\u0000${outcome.diff ?? ''}`
      const existing = groups.get(key)
      if (existing) {
        existing.agents.push(agentId)
        continue
      }
      groups.set(key, { ...outcome, agents: [agentId] })
    }
  }

  // Ranked once per group and then sorted, rather than ranked inside the
  // comparator: `rank` lowercases the verdict, and a comparator runs O(n log n)
  // times, so a fleet-wide run whose hosts disagree - hundreds of groups -
  // allocated a fresh lowercased string twice per comparison, and the whole
  // summary is rebuilt each time a poll lands another host's answer.
  const outcomes = [...groups.values()]
    .map((outcome) => ({ outcome, rank: rank(outcome.verdict) }))
    .sort((left, right) => {
      const byRank = left.rank - right.rank
      if (byRank !== 0) return byRank
      const l = left.outcome
      const r = right.outcome
      if (l.agents.length !== r.agents.length) return r.agents.length - l.agents.length
      return l.resource.localeCompare(r.resource)
    })
    .map(({ outcome }) => outcome)

  return { returned, failed, unreadable, outcomes }
}

// Where a verdict sorts, and the reason this is a no-op allowlist rather than a
// list of the verdicts that count as changes.
//
// It was the other way round: only "would change" and "would run" ranked as
// something worth reading first. But an applier's dry-run message is its own
// sentence, and internal/agent/ emits two dozen of them - "would install",
// "would create", "would remove", "would mount", "would set and persist",
// "would configure repository". Every one of those sorted *below* the unchanged
// rows, so a dry run that would install a package on forty-three hosts buried
// it under the resources it would leave alone - which is the one thing the
// aggregation exists to surface. "failed (...)" and "skipped (...)" sorted
// there too, beneath the no-ops.
//
// Inverted, the unknown case is the safe one: a verdict a newer agent invents
// ranks with the changes and gets read, rather than being filed as a no-op on
// the strength of a word this build failed to recognise. StateReport's
// `classify` makes the same choice for the same reason.
//
// The order itself: a resource the run could not evaluate, then everything it
// would touch (and everything unrecognised), then a resource it never looked at
// because a requisite failed, then the ones already in their desired state.
// The rank a resource already in its desired state takes, named because
// `nothingWouldChange` asks for it by meaning rather than by number.
const UNCHANGED = 3

function rank(verdict: string): number {
  const v = verdict.toLowerCase()
  if (v.startsWith('failed')) return 0
  if (v.startsWith('unchanged')) return UNCHANGED
  if (v.startsWith('skipped')) return 2
  return 1
}

// Whether "nothing would change" is a sentence this summary supports.
//
// Exported because it is the check a caller cannot be trusted to re-derive.
// `outcomes.length === 0` is the obvious test and it is wrong three ways over: a
// fleet where every agent failed holds no outcomes, so does one where every
// answer was unreadable, and so does one where nobody has answered yet - while a
// fleet that genuinely has nothing to do holds an `unchanged` outcome per
// resource and fails the test. Each of the first three reads as a fleet already
// in sync, which is the most consequential thing a dry run can get wrong, and
// the fourth reads as work to review where there is none.
//
// So: somebody answered, everybody who answered was read, and every reading was
// a no-op.
export function nothingWouldChange(summary: DryRunSummary): boolean {
  if (summary.returned === 0) return false
  if (summary.failed.length > 0 || summary.unreadable.length > 0) return false
  return summary.outcomes.every((outcome) => rank(outcome.verdict) === UNCHANGED)
}

// parseReport splits one agent's report into per-resource outcomes, attaching a
// diff to the resource that owns it.
//
// The summary header is not a resource.
//
// A diff line belongs to the resource above it. Collected verbatim so two
// agents with byte-identical changes group, and one that differs does not.
export function parseReport(report: string): Omit<DryRunOutcome, 'agents'>[] {
  const outcomes: Omit<DryRunOutcome, 'agents'>[] = []
  let current: Omit<DryRunOutcome, 'agents'> | undefined

  for (const line of report.split('\n')) {
    if (line.startsWith('summary:') || line.startsWith('beacons:')) continue

    // The diff test comes before the resource test, and that order is what
    // makes the widened pattern above safe. A removal line reads "-old.value: x",
    // which is a "<kind>.<name>: <verdict>" shape once digits are allowed into
    // the kind - so asking "is this a resource line" first would lift a line out
    // of the diff it belongs to and invent a resource out of a file's contents.
    // A diff is only ever owned by the resource line directly above it, which is
    // the rule StateReport's parser keeps as well.
    if (current && isDiffLine(line)) {
      current.diff = current.diff === undefined ? line : `${current.diff}\n${line}`
      continue
    }

    const match = LINE.exec(line)
    if (match) {
      current = { resource: match[1], verdict: match[2].trim() }
      outcomes.push(current)
    }
  }

  return outcomes
}

// describe renders a group's headline: "file.motd would change on 43 agents".
export function describe(outcome: DryRunOutcome, total: number): string {
  const count = outcome.agents.length
  const scope = count === total ? `all ${total}` : `${count} of ${total}`
  return `${outcome.resource}: ${outcome.verdict} on ${scope} agent${count === 1 ? '' : 's'}`
}
