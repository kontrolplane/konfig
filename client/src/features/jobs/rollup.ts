import type { Job, JobAgentResult } from '@/lib/api/types'
import type { StatusVariant } from '@/components/status-variant'

// What a job's fan-out amounts to, as one reading both job surfaces share.
//
// A job is one command fanned out over NATS, so it has no status of its own: it
// has ninety-eight agents that succeeded and two that failed, and that is the
// normal case rather than an edge one. Both of the obvious collapses are
// misreports. "failed" hides ninety-eight machines that did what they were
// told, so an operator re-runs a fleet operation that mostly worked; "complete"
// hides the two that did not, which is the half of the page somebody opened it
// for. So the mixed case is its own reading, with its own word, its own colour
// and the counts in the label - never an average, and never the majority, both
// of which would answer a question about the fleet with a statistic about it.
//
// It lives in a module of its own because the list and the detail page have to
// agree: a run that reads "2 of 100 failed" in the table and "complete" on the
// page it links to teaches an operator to trust neither. Pure, so §10 tests it
// directly instead of inferring it from two renders.

export type JobReading =
  // The controlplane sent no summary for this job, which is not the same claim
  // as a summary of zeros. See countText.
  | 'unknown'
  // A job whose selector matched nothing, so there was never anything to await.
  | 'untargeted'
  // Agents are still to answer. The first result lands in ~20ms and a
  // thousand-agent job finishes in ~130ms, but an ssh-reached host or a slow
  // command takes as long as it takes, so this is a state a page sits in.
  | 'in-flight'
  // Every agent answered, none failed.
  | 'clean'
  // Some answered well and some did not, or some never answered at all.
  | 'mixed'
  // Every agent that answered failed.
  | 'failed'

export interface JobRollup {
  reading: JobReading
  variant: StatusVariant
  // The badge's own words: short enough for a table cell, and carrying the
  // counts, because colour is never the only carrier of meaning (§2).
  label: string
  // One sentence naming the same fact in full, for the badge's title and for
  // the detail page's single live-region announcement.
  detail: string
  // The counts behind the reading. `undefined` is "we were not told" and is a
  // different statement from 0 - a job with no failures and a job whose
  // failures we cannot see must not render the same digit.
  total?: number
  answered?: number
  failed?: number
  // Targeted agents that have not answered: dispatched and still running, and
  // batched waves whose tasks do not exist yet. "has not answered" is one fact
  // however far the task got, and it is not "answered with nothing".
  awaiting?: number
  // How many agents have a task row at all, when the endpoint sent them.
  dispatched?: number
}

// A result the agent has finished with, in either direction. The controlplane
// counts `returned` the same way (buildJobReport), so this is the console
// agreeing with it rather than inventing a second definition.
export function hasAnswered(agent: JobAgentResult): boolean {
  return agent.status === 'completed' || agent.status === 'failed'
}

// A result that went wrong, which is not quite the same question as
// `status === 'failed'`.
//
// An error string outranks the status word. The controlplane sets the two
// together for an agent's own report (handleTaskResult: an error in the payload
// is what makes a task failed), but not everything goes down that path - a
// stale task is failed with a reason by a sweep, and an ssh-reached host is
// marked by sshfleet - and `konfig run` itself counts
// `status == failed || error != ""` when it decides its exit code
// (internal/cli/main.go). So this is the console agreeing with the CLI: a run
// that exits non-zero for an operator must not read as a clean fan-out in the
// console two minutes later.
export function hasFailed(agent: JobAgentResult): boolean {
  return agent.status === 'failed' || (agent.error ?? '') !== ''
}

// A count rendered as what it is, or as the absence of one.
//
// `0` is a fact: no agent failed. `—` is the console saying it was not told.
// Rendering the second as the first is the quietest misreport on the page,
// because it looks exactly like good news.
export function countText(value?: number): string {
  return value === undefined ? '—' : String(value)
}

// Where a per-agent result sorts when the page puts what needs attention first.
//
// Unknown statuses sort just behind failures rather than with the clean
// returns: a status this console cannot read is not evidence that a host is
// fine, which is the same reasoning as status-variant's `outline` fallthrough.
const RANK = new Map<string, number>([
  ['running', 2],
  ['pending', 3],
  ['completed', 4],
])
const FAILED = 0
const UNRANKED = 1

// A Map rather than indexing a record: a bare object literal carries
// Object.prototype, so a status of "constructor" off the wire answers with a
// function instead of undefined and the fallthrough never runs.
export function resultRank(agent: JobAgentResult): number {
  if (hasFailed(agent)) return FAILED
  return RANK.get(agent.status) ?? UNRANKED
}

// Whether a job still has agents to hear from, which is what decides how hard
// the list polls (see jobsQuery).
//
// Asked separately from jobRollup rather than read off its `reading`, because
// `mixed` covers both a finished partial run and one still in flight, and the
// difference is the whole question here. The same precedence as jobRollup's
// `finished`: the controlplane's verdict when it sent one, derived from the
// counts when it did not. A job with no targets has nothing to await, and one
// whose counts were never sent reads as settled - another poll will not make
// the controlplane start sending a summary it does not have.
//
// It does not build the rollup's strings: the list asks this of every row on
// every poll, and only needs the yes or no.
export function jobInFlight(job: Job): boolean {
  const total = job.total ?? job.targets
  if (total === undefined || total === 0) return false
  if (job.complete !== undefined) return !job.complete
  const answered = job.agents ? job.agents.filter(hasAnswered).length : job.returned
  return answered !== undefined && answered < total
}

export function jobRollup(job: Job): JobRollup {
  // Which of the two endpoints answered decides which field is the truth, and
  // they do not overlap. GET /jobs/{id} sends every agent's result but leaves
  // `failed` at zero - controlplane buildJobReport never sets it - while GET
  // /jobs sends `failed` from a page-wide aggregate and `agents: null`, because
  // carrying every agent's row into a list would be the N+1 it was written to
  // avoid. So: count the array when the endpoint sent one, and take the summary
  // when it did not.
  //
  // `?? null` rather than a truthiness test on `job.agents` alone because the
  // list endpoint sends the key with a null value, and null has to be told
  // apart from `[]` - an empty array is a detail read of a job whose tasks do
  // not exist yet, and its zero failures are a real zero.
  const results = job.agents ?? null
  const failed = results ? results.filter(hasFailed).length : job.failed
  const dispatched = results ? results.length : undefined
  const answered = results ? results.filter(hasAnswered).length : job.returned

  // `targets` is the job's own fixed target count and is always sent; `total` is
  // the report's copy of it. Either answers "how many agents was this for".
  const total = job.total ?? job.targets

  // The unknown reading comes first so everything below it can be arithmetic
  // rather than three more `?? 0`s - each of which would be a zero standing in
  // for a count nobody sent, which is the one substitution this module exists
  // to refuse.
  if (answered === undefined || failed === undefined || total === undefined)
    return {
      total,
      answered,
      failed,
      dispatched,
      awaiting: undefined,
      reading: 'unknown',
      variant: 'outline',
      label: 'not reported',
      detail: 'the controlplane sent no completion summary for this job.',
    }

  const awaiting = Math.max(0, total - answered)
  const counts = { total, answered, failed, awaiting, dispatched }

  if (total === 0)
    return {
      ...counts,
      reading: 'untargeted',
      variant: 'secondary',
      label: 'no agents targeted',
      detail: 'no agent was targeted by this job, so there was nothing to dispatch.',
    }

  // The controlplane's own verdict when it sent one, derived otherwise. It
  // marks a job complete once returns reach the target count, which is why a
  // batched job whose later waves have no tasks yet still reads as in flight.
  const finished = job.complete ?? answered >= total
  const one = total === 1

  if (!finished) {
    if (failed === 0)
      return {
        ...counts,
        reading: 'in-flight',
        variant: 'info',
        label: `${answered}/${total} returned`,
        detail: `in flight: ${answered} of ${total} agents have answered, and none has failed.`,
      }

    // A failure while the job is still running is not the job's verdict yet -
    // more agents are still to answer - so it reads as needing attention rather
    // than as a failed run, and the label carries both numbers so the reading
    // cannot be mistaken for a finished one.
    return {
      ...counts,
      reading: 'mixed',
      variant: 'warning',
      label: `${failed} failed, ${answered}/${total}`,
      detail: `in flight: ${answered} of ${total} agents have answered, and ${failed} of those failed.`,
    }
  }

  if (failed === 0 && awaiting === 0)
    return {
      ...counts,
      reading: 'clean',
      variant: 'success',
      label: 'complete',
      detail: one
        ? 'the one agent this job targeted answered without failing.'
        : `all ${total} agents answered without failing.`,
    }

  // Every answer was a failure. Distinct from the mixed reading below on
  // purpose: nothing on the fleet did this job's work, which is a different
  // thing to go and look at than two hosts out of a hundred.
  if (failed === answered && awaiting === 0)
    return {
      ...counts,
      reading: 'failed',
      variant: 'error',
      label: one ? 'failed' : `all ${total} failed`,
      detail: one
        ? 'the one agent this job targeted failed.'
        : `every one of the ${total} agents this job targeted failed.`,
    }

  // The partial case, said out loud. `warning` rather than `error` or `success`
  // because it is neither: it is the reading that asks for someone to look at
  // the failures without claiming the run did nothing.
  return {
    ...counts,
    reading: 'mixed',
    variant: 'warning',
    label: failed > 0 ? `${failed} of ${total} failed` : `${answered} of ${total} returned`,
    detail:
      failed > 0
        ? `${failed} of ${total} agents failed; ${answered - failed} succeeded${awaiting > 0 ? `, and ${awaiting} never answered` : ''}.`
        : `${answered} of ${total} agents answered without failing; ${awaiting} never answered.`,
  }
}
