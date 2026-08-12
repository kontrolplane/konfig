import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { orchestrationRunQuery, orchestrationsQuery } from '@/lib/queries/orchestrations'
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

const runVariant: Record<OrchestrationRunStatus, 'default' | 'secondary' | 'destructive'> = {
  succeeded: 'default',
  running: 'secondary',
  failed: 'destructive',
}

const stepVariant: Record<StepStatus, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  succeeded: 'default',
  running: 'secondary',
  pending: 'secondary',
  failed: 'destructive',
  skipped: 'outline',
}

// The bar under a step: agents that have returned over the agents the step
// fanned out to. A number alone hides whether a long run is moving.
const barColour: Record<StepStatus, string> = {
  succeeded: 'bg-green-500',
  running: 'bg-blue-500',
  pending: 'bg-muted-foreground/30',
  failed: 'bg-destructive',
  skipped: 'bg-amber-500',
}

function StepRow({ step, index, first }: { step: StepResult; index: number; first: boolean }) {
  const done = step.total > 0 ? Math.min(step.returned / step.total, 1) : 0

  return (
    <div className={cn('px-4 py-3', !first && 'border-t border-border')}>
      <div className="flex items-center gap-3 text-sm">
        <span className="w-4 shrink-0 text-xs tabular-nums text-muted-foreground">{index + 1}</span>
        <span className="min-w-0 flex-1 truncate font-medium">{step.name}</span>
        <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
          {step.returned}/{step.total}
        </span>
        <Badge variant={stepVariant[step.status]} className="shrink-0">
          {step.status}
        </Badge>
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
        <div
          className={cn('h-full transition-all', barColour[step.status])}
          style={{ width: `${Math.round(done * 100)}%` }}
        />
      </div>
      {step.job_id && (
        <p className="mt-1.5 text-xs text-muted-foreground">
          job <code className="text-[11px]">{step.job_id}</code>
        </p>
      )}
    </div>
  )
}

export function View() {
  const { runId } = useParams({ strict: false })

  const { data: run, isPending } = useQuery({
    ...orchestrationRunQuery(runId ?? ''),
    // A running orchestration is the one thing in this section that changes on
    // its own, so poll while it does and stop when it settles.
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 1000 : false),
  })
  const { data: orchestrations } = useQuery(orchestrationsQuery())

  if (isPending) return <DetailSkeleton />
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
              ) : (
                <DetailEmpty>
                  the orchestration this ran has been removed from the git source.
                </DetailEmpty>
              )}
            </DetailSection>

            {failed.length > 0 && (
              <DetailSection label="failed steps">
                <DetailCard>
                  {failed.map((step) => (
                    <div key={step.name} className="px-4 py-2.5 text-sm">
                      <span className="font-medium">{step.name}</span>
                      <span className="ml-2 text-xs tabular-nums text-muted-foreground">
                        {step.returned}/{step.total} returned
                      </span>
                    </div>
                  ))}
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
              {run.steps.map((step, i) => (
                <StepRow key={step.name} step={step} index={i} first={i === 0} />
              ))}
            </Card>
          )}
        </DetailSection>
      </DetailColumns>
    </DetailPage>
  )
}
