import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, History } from 'lucide-react'
import type { Agent, Orchestration, OrchestrationRun, Step } from '@/lib/api/types'
import { orchestrationRunsQuery, orchestrationsQuery } from '@/lib/queries/orchestrations'
import { agentsQuery } from '@/lib/queries/agents'
import { agentsMatching, selectorSummary } from '@/lib/selector'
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
import { Button } from '@/components/ui/button'

// The most recent runs shown on the detail page; the runs list has the rest.
const RECENT_RUNS = 5

function statusVariant(
  status: OrchestrationRun['status'],
): 'default' | 'secondary' | 'destructive' {
  if (status === 'succeeded') return 'default'
  if (status === 'running') return 'secondary'
  return 'destructive'
}

// One step of the workflow: its position, what it runs, and where — including
// how many agents it currently fans out to, since a step whose selector matches
// nothing runs on an empty set and silently succeeds. Steps tile across the
// width in reading order rather than stacking down a narrow column.
function StepCard({
  step,
  index,
  agents,
  known,
}: {
  step: Step
  index: number
  agents: Agent[]
  known: boolean
}) {
  const matched = agentsMatching(step.selector, agents)
  return (
    <div className="flex h-full flex-col rounded-xl bg-muted/20 p-3 ring-1 ring-foreground/10">
      <div className="flex items-baseline gap-2">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] tabular-nums text-muted-foreground">
          {index + 1}
        </span>
        <span className="min-w-0 truncate font-medium">{step.name}</span>
      </div>
      <dl className="mt-2 space-y-1 text-sm">
        <div className="flex items-baseline gap-2">
          <dt className="text-xs text-muted-foreground">runs</dt>
          <dd className="min-w-0">
            <code className="break-all text-xs">{step.function}</code>
          </dd>
        </div>
        <div className="flex items-baseline gap-2">
          <dt className="text-xs text-muted-foreground">on</dt>
          <dd className="min-w-0">
            <code className="break-all text-xs text-muted-foreground">
              {selectorSummary(step.selector)}
            </code>
          </dd>
          {known && (
            <dd
              className={
                matched.length === 0
                  ? 'ml-auto shrink-0 text-xs text-amber-600 dark:text-amber-500'
                  : 'ml-auto shrink-0 text-xs tabular-nums text-muted-foreground'
              }
            >
              {matched.length === 0 ? (
                <span className="inline-flex items-center gap-1">
                  <AlertTriangle aria-hidden className="size-3" />0 agents
                </span>
              ) : (
                `${matched.length} agent${matched.length === 1 ? '' : 's'}`
              )}
            </dd>
          )}
        </div>
      </dl>
      {(step.batch || (step.require && step.require.length > 0) || step.continue_on_failure) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {step.batch && (
            <Badge variant="secondary" className="font-mono font-normal">
              batch {step.batch}
            </Badge>
          )}
          {step.require && step.require.length > 0 && (
            <Badge variant="secondary" className="font-mono font-normal">
              after {step.require.join(', ')}
            </Badge>
          )}
          {step.continue_on_failure && <Badge variant="secondary">continue-on-failure</Badge>}
        </div>
      )}
    </div>
  )
}

function OrchestrationDetail({
  orchestration,
  runs,
  agents,
  known,
}: {
  orchestration: Orchestration
  runs: OrchestrationRun[]
  agents: Agent[]
  known: boolean
}) {
  return (
    <DetailColumns
      aside={
        <>
          <DetailSection
            label="recent runs"
            action={
              runs.length > 0 && (
                <Link
                  to="/orchestration-runs"
                  className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                >
                  all runs
                </Link>
              )
            }
          >
            {runs.length === 0 ? (
              <DetailEmpty>this orchestration has not run yet.</DetailEmpty>
            ) : (
              <DetailCard>
                {runs.slice(0, RECENT_RUNS).map((run) => (
                  <Link
                    key={run.id}
                    to="/orchestration-runs/$runId"
                    params={{ runId: run.id }}
                    className="group flex items-center gap-3 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <Badge variant={statusVariant(run.status)}>{run.status}</Badge>
                    <span className="ml-auto text-xs text-muted-foreground">
                      <DateTooltip date={run.created_at} />
                    </span>
                    <ChevronRight
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                    />
                  </Link>
                ))}
              </DetailCard>
            )}
          </DetailSection>

          <p className="text-xs text-muted-foreground">
            created <DateTooltip date={orchestration.created_at} /> &middot; updated{' '}
            <DateTooltip date={orchestration.updated_at} />
          </p>
        </>
      }
    >
      <DetailSection label="steps">
        {orchestration.steps.length === 0 ? (
          <DetailEmpty>this orchestration declares no steps.</DetailEmpty>
        ) : (
          <ol className="grid gap-2 md:grid-cols-2">
            {orchestration.steps.map((step, i) => (
              <li key={step.name} className="min-w-0">
                <StepCard step={step} index={i} agents={agents} known={known} />
              </li>
            ))}
          </ol>
        )}
      </DetailSection>
    </DetailColumns>
  )
}

export function View() {
  const { orchestrationId } = useParams({ strict: false })
  const { data: orchestrations, isPending } = useQuery(orchestrationsQuery())
  const { data: allRuns } = useQuery(orchestrationRunsQuery())
  const { data: agents, isSuccess: fleetKnown } = useQuery(agentsQuery())
  const orchestration = orchestrations?.find((o) => o.id === orchestrationId)

  if (isPending) return <DetailSkeleton />
  if (!orchestration)
    return (
      <DetailNotFound backTo="/automation/orchestrations" backLabel="orchestrations">
        orchestration not found
      </DetailNotFound>
    )

  const runs = (allRuns ?? []).filter((r) => r.orchestration_id === orchestration.id)
  const steps = orchestration.steps.length
  const gated = orchestration.steps.filter((s) => s.require && s.require.length > 0).length

  return (
    <DetailPage
      backTo="/automation/orchestrations"
      backLabel="orchestrations"
      title={orchestration.name}
      actions={
        <Button size="sm" variant="outline" asChild>
          <Link to="/orchestration-runs">
            <History />
            runs
          </Link>
        </Button>
      }
      meta={[
        `${steps} step${steps === 1 ? '' : 's'}`,
        gated > 0 && `${gated} gated`,
        <>
          updated <DateTooltip date={orchestration.updated_at} />
        </>,
      ]}
    >
      <OrchestrationDetail
        orchestration={orchestration}
        runs={runs}
        agents={agents ?? []}
        known={fleetKnown}
      />
    </DetailPage>
  )
}
