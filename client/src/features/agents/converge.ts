import type { FleetEvent, Task } from '@/lib/api/types'

// Reading the report an agent returns from a converge, shared by every view that
// has to decide whether a run is worth an operator's attention.
//
// cmd/agent/state.go emits one of three shapes for a run that did not error:
//   - "summary: N changed, M failed, K skipped, L unchanged" ahead of the
//     per-resource lines (reports written before skipped was counted separately
//     carry three counts, and task history still holds them)
//   - "no-op: desired state unchanged since last converge (fast path)" when the
//     dispatched state hashes equal to the last clean converge, so the check pass
//     is skipped entirely
//   - a bare "beacons: N configured" note, when the state carries only beacons
//     and there were no resources to order
// A dry run takes the summary shape too, with "would change" verdicts.

export interface ConvergeSummaryCounts {
  changed: number
  failed: number
  // A resource whose requisite failed or was itself skipped. Absent from reports
  // older than the agent that counts it separately, where a skip was filed as a
  // failure; zero is the honest reading of those, since the failure count already
  // includes them.
  skipped: number
  unchanged: number
}

// The skipped group is optional so a report from an older agent still parses:
// dropping to "no summary at all" would make every historical converge unreadable
// in the console rather than just less detailed.
const SUMMARY = /(\d+)\s+changed,\s+(\d+)\s+failed,(?:\s+(\d+)\s+skipped,)?\s+(\d+)\s+unchanged/i

// The counts off a report's summary line, wherever it sits: a partial converge
// can open with a note line instead. Undefined when the report has no summary
// (a fast-path no-op, a command's output, an error thrown before reporting).
export function parseConvergeSummary(body: string): ConvergeSummaryCounts | undefined {
  const match = body.match(SUMMARY)
  if (!match) return undefined
  return {
    changed: Number(match[1]),
    failed: Number(match[2]),
    skipped: match[3] === undefined ? 0 : Number(match[3]),
    unchanged: Number(match[4]),
  }
}

// A converge that touched nothing: nothing changed, and nothing failed or was
// skipped, so the host already matched its desired state. On a steady fleet these
// are almost all of the traffic (one per agent per interval, forever) and they
// are what the "hide no-ops" filters drop so the real events stay visible.
//
// `failed` is separate from the body because a task or event carries its own
// verdict (an error string, a failed status) that outranks whatever the text
// says: a run that died before it could report has no summary at all, and must
// never read as quiet.
//
// Nothing to classify. An empty report is not evidence of a quiet run, so it
// stays visible rather than being hidden on a guess.
//
// No summary line, so the only quiet shapes left are the fast-path no-op and a
// beacons-only report. Anything else is a command's output, or a shape this
// does not know yet. Either way, not something to hide.
export function isNoopConverge(body: string, failed = false): boolean {
  if (failed) return false

  const trimmed = body.trim()
  if (trimmed === '') return false

  // A skip is not quiet, which is why the third count is read rather than
  // ignored. `skipped` is reserved for a resource whose requisite failed or was
  // itself skipped (internal/agent/state.go), so today it cannot be non-zero
  // while `failed` is zero - and reading only changed and failed was correct on
  // the strength of that. But the invariant is the agent's to keep, not this
  // function's to assume: the first report that carries a skip on its own would
  // be filed as "unchanged", dropped by every hide-no-ops filter, and read back
  // to an operator as a host that already matched its desired state, when what
  // happened is that three resources were never looked at. ConvergeTimeline
  // ranks a skip above a change for the same reason.
  const summary = parseConvergeSummary(trimmed)
  if (summary) return summary.changed === 0 && summary.failed === 0 && summary.skipped === 0

  return /^no-op\b/i.test(trimmed) || /^beacons:\s*\d+\s+configured$/i.test(trimmed)
}

// What a task's outcome should be read from, split the way the agent sends it.
//
// A failed converge answers in two parts on purpose (internal/agent/main.go):
// `error` carries the one-line count, `result` carries the per-resource report.
// The obvious `error || result` throws the report away exactly when it is worth
// the most - a failed run then reads as "1 of 34 resource(s) failed" with
// nothing about which one, and the operator has a failure with no detail while
// the detail sits in a field nobody looked at.
export interface TaskOutcome {
  // The full text to render: the per-resource report whenever there is one.
  body: string
  // The run's own failure, to headline the body with. Empty when the body *is*
  // the failure (a run that died before it could report), so nothing is said
  // twice.
  headline: string
}

// The split itself, for the surfaces that hold a converge's two halves without
// holding a Task: a job's per-agent result, an event's data. Both carry the
// same `result`/`error` pair copied off the task.
//
// Only one of them, so there is nothing to split and nothing to headline.
//
// A command's stdout is not a report, and its error is still the thing to lead
// with: splitting it would headline the output with the exit status and hand it
// to a renderer that has no per-resource lines to find. The summary is what
// makes a body a report, and every report opens with one
// (internal/agent/state.go renderReport).
export function convergeOutcome(result: string, error: string): TaskOutcome {
  if (result === '' || error === '') return { body: result || error, headline: '' }

  if (parseConvergeSummary(result) === undefined) return { body: error, headline: '' }

  return { body: result, headline: error }
}

// Only a converge splits the two, and a task says outright whether it is one -
// so it is asked rather than guessed from the body.
export function taskOutcome(task: Task): TaskOutcome {
  const result = task.result ?? ''
  const error = task.error ?? ''

  if (task.task_type !== 'state') return { body: error || result, headline: '' }

  return convergeOutcome(result, error)
}

// A task whose converge changed nothing. Only a state task can be quiet: a
// command task's output is whatever it printed, and a pending or running task has
// not reported yet.
export function isNoopTask(task: Task): boolean {
  if (task.task_type !== 'state' || task.status !== 'completed') return false
  return isNoopConverge(task.result ?? '', Boolean(task.error))
}

// An event whose converge changed nothing. state.result is the periodic converge
// and the bulk of the noise; job.returned carries the same report shape for a
// console- or CLI-triggered run, and is quiet on the same terms.
export function isNoopEvent(event: FleetEvent): boolean {
  const carriesReport =
    (event.category === 'state' && event.name === 'result') ||
    (event.category === 'job' && event.name === 'returned')
  if (!carriesReport) return false

  const data = event.data ?? {}
  const error = data.error === undefined || data.error === null ? '' : String(data.error)
  const result = data.result === undefined || data.result === null ? '' : String(data.result)
  const failed = error !== '' || String(data.status ?? '') === 'failed'

  return isNoopConverge(error || result, failed)
}
