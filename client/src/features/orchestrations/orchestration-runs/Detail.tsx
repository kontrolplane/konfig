import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { orchestrationRunQuery, orchestrationsQuery } from '@/features/orchestrations/queries'
import { durationBetween, formatDuration } from '@/features/orchestrations/duration'
import { StepProgress } from '@/features/orchestrations/StepProgress'
import type { Step, StepResult } from '@/lib/api/types'
import { selectorSummary } from '@/lib/selector'
import { DateTooltip } from '@/components/DateTooltip'
import { RunStatusBadge, StepStatusBadge } from '@/components/StatusBadge'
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
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

// The run and step badges go through the shared StatusBadge components.
// This page carried its own copy of both maps, and they had already drifted:
// `skipped` was amber here and neutral grey in StatusBadge.tsx, so the same
// step read as two different outcomes depending on which page an operator
// happened to be looking at. One map, one answer - and StatusBadge keys both
// maps by the generated unions, so a status added in pkg/types fails the build
// rather than falling through to the solid default pill.

function StepRow({
  step,
  index,
  declared,
}: {
  step: StepResult
  index: number
  // The step as the orchestration declares it, matched by name. Absent when the
  // definition could not be loaded or no longer declares this step - a run is
  // history and outlives the config that produced it.
  declared?: Step
}) {
  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-3 text-sm">
        <span aria-hidden className="w-5 shrink-0 text-ui tabular-nums text-muted-foreground">
          {index + 1}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{step.name}</span>
        <span className="shrink-0 text-ui tabular-nums text-muted-foreground">
          {step.returned}/{step.total}
          <span className="sr-only"> agents returned</span>
        </span>
        <StepStatusBadge status={step.status} />
      </div>
      {/* What the step actually ran, and where. A run's steps used to be a name
          and a count, so diagnosing "why did restart-web fail" began by
          navigating away to the definition to find out what restart-web even
          is - two facts the definition page works hard to present and this one
          dropped, while already holding the definition for the sidebar link. */}
      {declared && (
        <p className="ml-8 mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 text-ui text-muted-foreground">
          <code className="break-all">{declared.function}</code>
          <span aria-hidden className="text-muted-foreground/40">
            &middot;
          </span>
          <code className="break-all">{selectorSummary(declared.selector)}</code>
        </p>
      )}
      {/* The count beside the status already carries this for a screen reader. */}
      <StepProgress
        value={step.returned}
        total={step.total}
        status={step.status}
        className="mt-2"
      />
      {/* The job id was dead text: the one thing an operator wants from a
          failed step is which agents it failed on, and that is a page now. */}
      {step.job_id && (
        <p className="mt-1.5 text-ui text-muted-foreground">
          <Link
            to="/jobs/$jobId"
            params={{ jobId: step.job_id }}
            className="underline decoration-border underline-offset-4 hover:decoration-foreground"
          >
            job <code className="break-all text-2xs">{step.job_id}</code>
          </Link>
        </p>
      )}
    </li>
  )
}

// A failed fetch is not a missing run: an operator chasing a failed deploy must
// not be told the run is gone when the controlplane is simply down.
export function View() {
  const { runId } = useParams({ strict: false })

  // The poll lives in the factory now - a run that is running refreshes every
  // second and stops the moment it settles - so this call site no longer
  // restates it and the runs list cannot disagree with this page about it.
  const { data: run, isPending, isError } = useQuery(orchestrationRunQuery(runId ?? ''))
  const {
    data: orchestrations,
    isPending: definitionsPending,
    isError: definitionsFailed,
  } = useQuery(orchestrationsQuery())

  if (isPending) return <DetailSkeleton />
  if (isError)
    return (
      <DetailError backTo="/orchestration-runs" backLabel="orchestration runs">
        could not load this run
      </DetailError>
    )
  if (!run)
    return (
      <DetailNotFound
        backTo="/orchestration-runs"
        backLabel="orchestration runs"
        // A run is execution history, not something git declared, so the
        // default git-source hint would send an operator to their config repo
        // looking for something that was never there.
        hint="runs are pruned after their retention window."
      >
        run not found
      </DetailNotFound>
    )

  const definition = orchestrations?.find((o) => o.id === run.orchestration_id)
  const declaredSteps = new Map((definition?.steps ?? []).map((step) => [step.name, step]))
  const settled = run.steps.filter((s) => s.status !== 'pending' && s.status !== 'running').length
  const failed = run.steps.filter((s) => s.status === 'failed')
  const running = run.status === 'running'

  // How long it took, in place of the second timestamp. "started 3h ago ·
  // updated 3h ago" asked the reader to subtract two relative times to learn
  // the run lasted four minutes. A live run counts up instead; the one-second
  // poll above is what re-renders it.
  const elapsed = running
    ? formatDuration(Date.now() - new Date(run.created_at).getTime())
    : durationBetween(run.created_at, run.updated_at)

  return (
    <DetailPage
      backTo="/orchestration-runs"
      backLabel="orchestration runs"
      title={run.name}
      badges={<RunStatusBadge status={run.status} />}
      meta={[
        // Polled text inside no live region is silent: a screen-reader user got
        // no announcement that the run advanced or finished, only a page that
        // quietly rewrote itself every second. Switched off once the run
        // settles, so a finished page stops re-announcing.
        <span key="progress" aria-live={running ? 'polite' : 'off'}>
          {settled}/{run.steps.length} steps complete
        </span>,
        <>
          started <DateTooltip date={run.created_at} />
        </>,
        elapsed && (running ? `running for ${elapsed}` : `ran for ${elapsed}`),
      ]}
    >
      <DetailColumns
        aside={
          <>
            <DetailSection label="orchestration">
              {definition ? (
                <DetailCard>
                  <Link
                    to="/orchestrations/$orchestrationId"
                    params={{ orchestrationId: definition.id }}
                    className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                  >
                    <span className="min-w-0 truncate font-medium">{definition.name}</span>
                    <span className="ml-auto shrink-0 text-ui text-muted-foreground">
                      {definition.steps.length} step
                      {definition.steps.length === 1 ? '' : 's'}
                    </span>
                    <ChevronRight
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                    />
                  </Link>
                </DetailCard>
              ) : definitionsPending ? (
                <Skeleton className="h-11" />
              ) : definitionsFailed ? (
                <DetailEmpty>the orchestration this ran could not be loaded.</DetailEmpty>
              ) : (
                <DetailEmpty>
                  the orchestration this ran has been removed from the git source.
                </DetailEmpty>
              )}
            </DetailSection>

            {failed.length > 0 && (
              <DetailSection label="failed steps">
                <DetailCard>
                  <ul className="divide-y divide-border">
                    {failed.map((step) => {
                      const facts = (
                        <>
                          <span className="min-w-0 flex-1 truncate font-medium">{step.name}</span>
                          <span className="shrink-0 text-ui tabular-nums text-muted-foreground">
                            {step.returned}/{step.total} returned
                          </span>
                        </>
                      )

                      // This is the panel an operator on a broken run reads
                      // first, and it used to be a dead end: the step's name and
                      // a count, as plain text, with the per-agent errors one
                      // field away in `job_id` and no way to reach them but to
                      // go and find the step again in the list below. A step
                      // that never dispatched a job has no job to link to, so it
                      // stays a plain row rather than a link to nowhere.
                      return (
                        <li key={step.name}>
                          {step.job_id ? (
                            <Link
                              to="/jobs/$jobId"
                              params={{ jobId: step.job_id }}
                              className="focus-ring-inset group flex items-baseline gap-2 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                            >
                              {facts}
                              <ChevronRight
                                aria-hidden
                                className="size-4 shrink-0 self-center text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                              />
                            </Link>
                          ) : (
                            <div className="flex items-baseline gap-2 px-4 py-2.5 text-sm">
                              {facts}
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </DetailCard>
              </DetailSection>
            )}
          </>
        }
      >
        <DetailSection label="steps">
          {run.steps.length === 0 ? (
            <DetailEmpty>this run recorded no steps.</DetailEmpty>
          ) : (
            <Card className="gap-0 p-0" aria-live={running ? 'polite' : 'off'}>
              {/* Steps run in order, so the numbering is the list itself. */}
              <ol className="divide-y divide-border">
                {run.steps.map((step, i) => (
                  <StepRow
                    key={step.name}
                    step={step}
                    index={i}
                    declared={declaredSteps.get(step.name)}
                  />
                ))}
              </ol>
            </Card>
          )}
        </DetailSection>
      </DetailColumns>
    </DetailPage>
  )
}
