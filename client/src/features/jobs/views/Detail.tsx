import { useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { JobAgentResult } from '@/lib/api/types'
import { jobQuery } from '@/features/jobs/queries'
import { StateReport } from '@/features/agents/components/StateReport'
import { convergeOutcome } from '@/features/agents/converge'
import { DateTooltip } from '@/components/DateTooltip'
import {
  DetailCard,
  DetailColumns,
  DetailEmpty,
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

function statusVariant(status: JobAgentResult['status']) {
  switch (status) {
    case 'failed':
      return 'destructive' as const
    case 'completed':
      return 'secondary' as const
    default:
      return 'default' as const
  }
}

export function View() {
  const { jobId } = useParams({ strict: false })
  const { data: job, isPending, isError } = useQuery(jobQuery(jobId ?? ''))

  if (isPending) return <DetailSkeleton />
  if (isError || !job)
    return (
      <DetailNotFound backTo="/jobs" backLabel="jobs">
        job not found
      </DetailNotFound>
    )

  const failed = job.agents?.filter((agent) => agent.status === 'failed') ?? []

  return (
    <DetailPage
      backTo="/jobs"
      backLabel="jobs"
      title={job.function}
      badges={
        <Badge variant={failed.length > 0 ? 'destructive' : 'secondary'} className="font-normal">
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
                      <dd className="tabular-nums">{failed.length}</dd>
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
          {(job.agents ?? []).length === 0 ? (
            <DetailEmpty>no agent has returned yet; results appear here as they land.</DetailEmpty>
          ) : (
            <div className="space-y-3">
              {(job.agents ?? []).map((agent) => {
                // A converge that failed sends its report and the one-line count
                // separately, so reading the error first would replace this
                // host's whole report with the line counting it - on the one
                // page whose job is to say which of a hundred hosts broke, and
                // on what.
                const { body, headline } = convergeOutcome(agent.result ?? '', agent.error ?? '')
                return (
                  <DetailCard key={agent.task_id}>
                    <div className="flex items-center gap-3 px-4 py-2.5">
                      <Link
                        to="/agents/$agentId"
                        params={{ agentId: agent.agent_id }}
                        className="min-w-0 truncate text-sm font-medium underline decoration-border underline-offset-4 hover:decoration-foreground"
                      >
                        {agent.agent_id}
                      </Link>
                      <Badge
                        variant={statusVariant(agent.status)}
                        className="ml-auto shrink-0 font-normal"
                      >
                        {agent.status}
                      </Badge>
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
                          className="max-h-[20rem]"
                        />
                      </div>
                    )}
                  </DetailCard>
                )
              })}
            </div>
          )}
        </DetailSection>
      </DetailColumns>
    </DetailPage>
  )
}
