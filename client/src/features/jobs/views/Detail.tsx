import { useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { Job, JobAgentResult } from '@/lib/api/types'
import { jobQuery } from '@/features/jobs/queries'
import { CancelJobButton, RerunFailedButton } from '@/features/jobs/components/JobActions'
import { StateReport } from '@/features/agents/components/StateReport'
import { convergeOutcome } from '@/features/agents/converge'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusBadge } from '@/components/StatusBadge'
import {
  DetailCard,
  DetailColumns,
  DetailEmpty,
  DetailError,
  DetailNotFound,
  DetailPage,
  DetailSection,
  DetailSkeleton,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'

// One fan-out, agent by agent.
//
// The controlplane has served this since phase 1 and the console imported none
// of it, so a reactor that converged forty hosts was discoverable only as forty
// loose events, and an orchestration step rendered `job <uuid>` as dead text.
// Polled rather than streamed: the list already refreshes on a timer, an SSE
// connection per open detail page is a connection the server holds, and a job
// that finishes in 130 ms across a thousand agents does not need sub-second
// updates to read correctly.

// The per-agent status goes through the shared StatusBadge, because
// JobAgentResult['status'] *is* TaskStatus and that is exactly what it maps.
// The local copy this page carried answered outside the console's outcome
// family altogether: a running agent came back `default`, the solid primary
// pill and so the loudest thing on a page whose whole subject is which host
// broke, and a failed one came back `destructive`, a different failure design
// from every other failure in the console.

// The anchor a failure count jumps to. A 200-agent fan-out with three failures
// buried in it is the case this page exists for, and a count with nowhere to
// click is the operator scrolling past 197 successful reports to find them.
const anchor = (agent: JobAgentResult) => `agent-${agent.task_id}`

// Failures first, order otherwise preserved.
//
// The server returns tasks in whatever order it holds them, and the page
// rendered them that way - each with its own report pane - so the three hosts
// that matter sat wherever they happened to land. The orchestration run page
// solves the same problem with its "failed steps" aside; this is the same idea
// applied to the list itself, so the top of the page is the part worth reading.
function failedFirst(agents: JobAgentResult[]): JobAgentResult[] {
  return [...agents].sort((a, b) => {
    const rank = (agent: JobAgentResult) => (agent.status === 'failed' ? 0 : 1)
    return rank(a) - rank(b)
  })
}

// How many agents failed. `agents` is the authority on this page because the
// detail endpoint fills it; `failed` is the roll-up the list endpoint sends
// instead, and it stands in if a cached list row rendered here first.
function failures(job: Job): JobAgentResult[] {
  return (job.agents ?? []).filter((agent) => agent.status === 'failed')
}

// View is one job's per-agent results.
//
// A converge that failed sends its report and the one-line count separately, so
// reading the error first would replace this host's whole report with the line
// counting it - on the one page whose job is to say which of a hundred hosts
// broke, and on what.
export function View() {
  const { jobId } = useParams({ strict: false })
  const { data: job, isPending, isError } = useQuery(jobQuery(jobId ?? ''))

  if (isPending) return <DetailSkeleton />
  // A failed request and a job that is not there are two different answers, and
  // this page used to collapse them into one. `isError || !job` reported an
  // unreachable controlplane as "job not found", under DetailNotFound's default
  // hint - "it may have been removed from the git source" - which is doubly
  // wrong: a job is append-only execution history that git never declared, so
  // the operator was sent to their config repo to look for something that was
  // never there. Every orchestration page in this section already draws this
  // line; this was the one that did not.
  if (isError)
    return (
      <DetailError backTo="/jobs" backLabel="jobs">
        could not load this job
      </DetailError>
    )
  if (!job)
    return (
      <DetailNotFound
        backTo="/jobs"
        backLabel="jobs"
        hint="jobs are pruned after their retention window."
      >
        job not found
      </DetailNotFound>
    )

  const failed = failures(job)
  const failedCount = job.agents ? failed.length : (job.failed ?? 0)
  const agents = failedFirst(job.agents ?? [])

  return (
    <DetailPage
      backTo="/jobs"
      backLabel="jobs"
      title={job.function}
      // The two things the controlplane has always been able to do with a job
      // and the console could not ask for: stop the waves still queued, and
      // retry the hosts that failed. Both hide themselves for a member and for
      // a job they do not apply to, so the header carries no button that would
      // answer 403 or "nothing to rerun".
      actions={
        <>
          <RerunFailedButton job={job} failed={failed} count={failedCount} />
          <CancelJobButton job={job} />
        </>
      }
      badges={
        // No `font-normal`: it fought the badge primitive's own font-medium and
        // made this page's badges lighter than every other badge of the same
        // shape. The jobs list removed the same override for the same reason.
        // `error` rather than `destructive`, so a failed fan-out uses the one
        // outcome family the rest of the console reports failures in.
        <Badge variant={failedCount > 0 ? 'error' : 'secondary'}>
          {job.returned}/{job.total} returned
        </Badge>
      }
      meta={[
        // What caused it. An operator's own run says so rather than leaving a
        // gap that reads as missing data.
        job.trigger ? job.trigger : 'triggered by an operator',
        `${job.targets} agent${job.targets === 1 ? '' : 's'}`,
        <>
          started <DateTooltip date={job.created_at} />
        </>,
      ]}
    >
      <DetailColumns
        aside={
          <>
            <DetailSection label="summary">
              <DetailCard>
                <div className="px-4 py-2.5 text-sm">
                  <dl className="space-y-1.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-muted-foreground">returned</dt>
                      <dd className="tabular-nums">
                        {job.returned} of {job.total}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-muted-foreground">failed</dt>
                      {/* The count was the end of the road: it said three and
                          left the operator to find which three. It is the way
                          in now, jumping to the first failure - which, with the
                          sort above, is the top of the agents list. */}
                      <dd className="tabular-nums">
                        {failedCount > 0 && failed.length > 0 ? (
                          <a href={`#${anchor(failed[0])}`} className="prose-link">
                            {failedCount}
                          </a>
                        ) : (
                          failedCount
                        )}
                      </dd>
                    </div>
                    <div className="flex items-baseline justify-between gap-3">
                      <dt className="text-muted-foreground">complete</dt>
                      <dd>{job.complete ? 'yes' : 'in flight'}</dd>
                    </div>
                  </dl>
                </div>
              </DetailCard>
            </DetailSection>
          </>
        }
      >
        <DetailSection label="agents">
          {agents.length === 0 ? (
            <DetailEmpty>no agent has returned yet; results appear here as they land.</DetailEmpty>
          ) : (
            <div className="space-y-3">
              {agents.map((agent) => {
                const result = agent.result ?? ''
                const { body, headline } = convergeOutcome(result, agent.error ?? '')
                // convergeOutcome is written for converges: given both halves
                // of a report it leads with whichever one carries the detail
                // and drops the other. For a `konfig run` that printed output
                // and then exited non-zero, the half it drops is the printed
                // output - the diagnosis. JobAgentResult carries no task_type,
                // so the kind of task cannot be asked for here the way
                // taskOutcome asks a Task; what can be checked is whether
                // anything was actually discarded, and if it was, it is shown
                // under the error rather than thrown away.
                const discarded = body !== result && result.trim() !== '' ? result : ''

                return (
                  // The anchor sits on a wrapper rather than on the card
                  // because DetailCard takes no id; scroll-mt keeps the card
                  // clear of the top of the viewport when the summary's failure
                  // count jumps here.
                  <div key={agent.task_id} id={anchor(agent)} className="scroll-mt-4">
                    <DetailCard>
                      <div className="flex items-center gap-3 px-4 py-2.5">
                        <Link
                          to="/agents/$agentId"
                          params={{ agentId: agent.agent_id }}
                          className="min-w-0 truncate text-sm font-medium underline decoration-border underline-offset-4 hover:decoration-foreground"
                        >
                          {agent.agent_id}
                        </Link>
                        <span className="ml-auto shrink-0">
                          <StatusBadge status={agent.status} />
                        </span>
                      </div>
                      {/* A converge's return is a per-resource report, so it is
                          rendered as one - diffs tinted, verdicts read - rather
                          than dropped into the page as grey prose. */}
                      {body && (
                        <div className="border-t border-border px-4 py-3">
                          <StateReport
                            text={body}
                            headline={headline}
                            tone={agent.status === 'failed' ? 'failed' : 'muted'}
                            className="max-h-80"
                          />
                        </div>
                      )}
                      {discarded && (
                        <div className="space-y-1.5 border-t border-border px-4 py-3">
                          <p className="text-ui text-muted-foreground">output</p>
                          <StateReport text={discarded} className="max-h-80" />
                        </div>
                      )}
                    </DetailCard>
                  </div>
                )
              })}
            </div>
          )}
        </DetailSection>
      </DetailColumns>
    </DetailPage>
  )
}
