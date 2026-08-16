import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { orchestrationRunQuery, orchestrationsQuery } from '@/features/orchestrations/queries'
import type { OrchestrationRunStatus, StepResult, StepStatus } from '@/lib/api/types'
import { cn } from '@/lib/utils'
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
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

const runVariant: Record<OrchestrationRunStatus, 'success' | 'info' | 'error'> = {
  succeeded: 'success',
  running: 'info',
  failed: 'error',
}

const stepVariant: Record<StepStatus, 'success' | 'info' | 'secondary' | 'error' | 'warning'> = {
  succeeded: 'success',
  running: 'info',
  pending: 'secondary',
  failed: 'error',
  // A skipped step is not a failure but not a pass either: something upstream
  // decided it should not run, which an operator still has to account for.
  skipped: 'warning',
}

// The bar under a step: agents that have returned over the agents the step
// fanned out to. A number alone hides whether a long run is moving.
const barColour: Record<StepStatus, string> = {
  succeeded: 'bg-primary',
  running: 'bg-primary/60',
  pending: 'bg-muted-foreground/30',
  failed: 'bg-destructive',
  skipped: 'bg-muted-foreground/40',
}

function StepRow({ step, index }: { step: StepResult; index: number }) {
  const done = step.total > 0 ? Math.min(step.returned / step.total, 1) : 0

  return (
    <li className="px-4 py-3">
      <div className="flex items-center gap-3 text-sm">
        <span aria-hidden className="w-5 shrink-0 text-xs tabular-nums text-muted-foreground">
          {index + 1}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{step.name}</span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {step.returned}/{step.total}
          <span className="sr-only"> agents returned</span>
        </span>
        <Badge variant={stepVariant[step.status]} className="shrink-0">
          {step.status}
        </Badge>
      </div>
      {/* The count beside the status already carries this for a screen reader. */}
      <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn('h-full transition-all', barColour[step.status])}
          style={{ width: `${Math.round(done * 100)}%` }}
        />
      </div>
      {/* The job id was dead text: the one thing an operator wants from a
          failed step is which agents it failed on, and that is a page now. */}
      {step.job_id && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          <Link
            to="/jobs/$jobId"
            params={{ jobId: step.job_id }}
            className="underline decoration-border underline-offset-4 hover:decoration-foreground"
          >
            job <code className="break-all text-[11px]">{step.job_id}</code>
          </Link>
        </p>
      )}
    </li>
  )
}

export function View() {
  const { runId } = useParams({ strict: false })

  const {
    data: run,
    isPending,
    isError,
  } = useQuery({
    ...orchestrationRunQuery(runId ?? ''),
    // A running orchestration is the one thing in this section that changes on
    // its own, so poll while it does and stop when it settles.
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 1000 : false),
  })
  const {
    data: orchestrations,
    isPending: definitionsPending,
    isError: definitionsFailed,
  } = useQuery(orchestrationsQuery())

  if (isPending) return <DetailSkeleton />
  // A failed fetch is not a missing run: an operator chasing a failed deploy
  // must not be told the run is gone when the control plane is simply down.
  if (isError)
    return (
      <Card className="flex flex-col items-center gap-2 py-16 text-center">
        <p className="font-medium">could not load this run</p>
        <p className="text-sm text-muted-foreground">
          the control plane did not respond.{' '}
          <Link to="/orchestration-runs" className="underline underline-offset-4">
            back to orchestration runs
          </Link>
        </p>
      </Card>
    )
  if (!run)
    return (
      <DetailNotFound backTo="/orchestration-runs" backLabel="orchestration runs">
        run not found
      </DetailNotFound>
    )

  const definition = orchestrations?.find((o) => o.id === run.orchestration_id)
  const settled = run.steps.filter((s) => s.status !== 'pending' && s.status !== 'running').length
  const failed = run.steps.filter((s) => s.status === 'failed')

  return (
    <DetailPage
      backTo="/orchestration-runs"
      backLabel="orchestration runs"
      title={run.name}
      badges={<Badge variant={runVariant[run.status]}>{run.status}</Badge>}
      meta={[
        `${settled}/${run.steps.length} steps complete`,
        <>
          started <DateTooltip date={run.created_at} />
        </>,
        <>
          updated <DateTooltip date={run.updated_at} />
        </>,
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
                    className="group flex items-center gap-3 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="min-w-0 truncate font-medium">{definition.name}</span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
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
                    {failed.map((step) => (
                      <li key={step.name} className="flex items-baseline gap-2 px-4 py-2.5 text-sm">
                        <span className="min-w-0 flex-1 truncate font-medium">{step.name}</span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                          {step.returned}/{step.total} returned
                        </span>
                      </li>
                    ))}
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
            <Card className="gap-0 p-0">
              {/* Steps run in order, so the numbering is the list itself. */}
              <ol className="divide-y divide-border">
                {run.steps.map((step, i) => (
                  <StepRow key={step.name} step={step} index={i} />
                ))}
              </ol>
            </Card>
          )}
        </DetailSection>
      </DetailColumns>
    </DetailPage>
  )
}
