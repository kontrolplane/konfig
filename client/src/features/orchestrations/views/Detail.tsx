import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  History,
  ListOrdered,
  Terminal,
  Workflow,
} from 'lucide-react'
import type { Agent, Orchestration, OrchestrationRun, Schedule, Step } from '@/lib/api/types'
import { orchestrationRunsQuery, orchestrationsQuery } from '@/features/orchestrations/queries'
import { RunNowButton } from '@/features/orchestrations/components/RunNowButton'
import { schedulesQuery } from '@/features/schedules/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching, selectorSummary } from '@/lib/selector'
import { describeCron } from '@/features/schedules/cron'
import { DateTooltip } from '@/components/DateTooltip'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import { RunStatusBadge } from '@/components/StatusBadge'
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
import { Button } from '@/components/ui/button'

// The most recent runs shown on the detail page; the runs list has the rest.
const RECENT_RUNS = 5

// The run outcome goes through the shared RunStatusBadge. This page held a
// third copy of the same status-to-variant map - the run detail and the
// orchestrations list had the other two - which is how `skipped` ended up amber
// on one page and grey on another: retune one and half the console's outcomes
// move while the rest stay put.

// One step of the workflow: its place in the order, what it runs, where, and
// what it waits for. Laid out as a row on a numbered rail rather than as a tile
// in a grid, because the order is the object: two steps side by side left an
// operator inferring the sequence from reading direction alone.
function StepRow({
  step,
  index,
  last,
  agents,
  known,
}: {
  step: Step
  index: number
  last: boolean
  agents: Agent[]
  known: boolean
}) {
  const matched = agentsMatching(step.selector, agents)
  const requires = step.require ?? []

  return (
    <li className="flex gap-3">
      {/* The rail: the step's number, and the line to the step that follows it. */}
      <div className="flex flex-col items-center">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-medium tabular-nums text-muted-foreground">
          {index + 1}
        </span>
        {!last && <span aria-hidden className="mt-1 w-px flex-1 bg-border" />}
      </div>

      <div className={`min-w-0 flex-1 ${last ? '' : 'pb-3'}`}>
        <div className="rounded-xl bg-muted/20 p-3 ring-1 ring-foreground/10">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 truncate text-sm font-medium">{step.name}</h3>
            {step.batch && (
              <Badge variant="secondary" className="font-mono font-normal">
                batch {step.batch}
              </Badge>
            )}
            {step.continue_on_failure && <Badge variant="secondary">continue-on-failure</Badge>}
          </div>

          <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <div className="flex min-w-0 items-baseline gap-2">
              <dt className="text-ui text-muted-foreground">runs</dt>
              <dd className="min-w-0">
                <code className="break-all text-ui">{step.function}</code>
              </dd>
            </div>
            <div className="flex min-w-0 items-baseline gap-2">
              <dt className="text-ui text-muted-foreground">on</dt>
              <dd className="min-w-0">
                <code className="break-all text-ui text-muted-foreground">
                  {selectorSummary(step.selector)}
                </code>
              </dd>
            </div>
            {/* The fan-out is a fact of its own, not a second value of the
                selector: an operator reading "0 agents" has to know it is a
                count of the fleet this step reaches right now. */}
            {known && (
              <div className="flex min-w-0 items-baseline gap-2">
                <dt className="text-ui text-muted-foreground">matches</dt>
                <dd className="min-w-0">
                  {matched.length === 0 ? (
                    <Badge variant="warning">
                      <AlertTriangle aria-hidden />0 agents
                    </Badge>
                  ) : (
                    <span className="text-ui tabular-nums text-muted-foreground">
                      {matched.length} agent{matched.length === 1 ? '' : 's'}
                    </span>
                  )}
                </dd>
              </div>
            )}
            {/* The gate that orders the flow: the steps that must succeed before
                this one starts. Spelled out as a labelled list of step names
                rather than one badge, which would clip a long chain. */}
            {requires.length > 0 && (
              <div className="flex min-w-0 items-baseline gap-2">
                <dt className="text-ui text-muted-foreground">only after</dt>
                <dd className="min-w-0">
                  <ul className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    {requires.map((name) => (
                      <li key={name} className="min-w-0">
                        <code className="break-all text-ui">{name}</code>
                      </li>
                    ))}
                  </ul>
                </dd>
              </div>
            )}
          </dl>
        </div>
      </div>
    </li>
  )
}

// The chain this orchestration sits in: what starts it, the workflow itself, the
// steps, and the run it leaves behind. The trigger stage names the schedules
// that fire it where there are any, since that relation is otherwise only
// visible from the schedule's own page.
function stages(orchestration: Orchestration, schedules: Schedule[]): FlowStage[] {
  const steps = orchestration.steps.length

  return [
    schedules.length > 0
      ? {
          label: schedules[0].name,
          hint: schedules.length > 1 ? `+${schedules.length - 1} more` : 'schedule',
          icon: CalendarClock,
        }
      : { label: 'konfig orchestrations run', hint: 'cli', icon: Terminal },
    { label: orchestration.name, icon: Workflow, subject: true },
    { label: `${steps} step${steps === 1 ? '' : 's'}`, hint: 'in order', icon: ListOrdered },
    { label: 'run', hint: 'recorded', icon: History },
  ]
}

function OrchestrationDetail({
  orchestration,
  runs,
  runsFailed,
  schedules,
  agents,
  known,
}: {
  orchestration: Orchestration
  runs: OrchestrationRun[]
  // Whether the run history could be fetched at all: without it, "has not run
  // yet" would read as a fact about the orchestration rather than a dead query.
  runsFailed: boolean
  // The schedules that fire this orchestration, if any.
  schedules: Schedule[]
  agents: Agent[]
  known: boolean
}) {
  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(orchestration, schedules)}>
        <p>
          the steps below run one at a time, in this order. each fans its function out to the agents
          its selector matches and the next waits for it to return; a step is skipped when something
          it requires did not succeed, and the first failure stops the run unless that step is
          marked continue-on-failure.
        </p>
      </FlowPanel>

      <DetailColumns
        aside={
          <>
            {/* Who fires this, other than a person at a terminal. The schedule
                pages carry the same relation from their side; without it here,
                an orchestration that runs itself every night looks manual. */}
            <DetailSection label="triggered by">
              {schedules.length === 0 ? (
                <DetailEmpty>
                  no schedule fires this: it runs when the cli asks, with{' '}
                  <code className="whitespace-nowrap text-ui">
                    konfig orchestrations run {orchestration.name}
                  </code>
                  .
                </DetailEmpty>
              ) : (
                <DetailCard>
                  {schedules.map((schedule) => {
                    const described = describeCron(schedule.cron)
                    return (
                      <Link
                        key={schedule.id}
                        to="/schedules/$scheduleId"
                        params={{ scheduleId: schedule.id }}
                        className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                      >
                        <CalendarClock
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <span className="min-w-0 truncate">{schedule.name}</span>
                        <span className="ml-auto min-w-0 truncate text-ui text-muted-foreground">
                          {described ?? schedule.cron}
                        </span>
                        <ChevronRight
                          aria-hidden
                          className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                        />
                      </Link>
                    )
                  })}
                </DetailCard>
              )}
            </DetailSection>

            <DetailSection
              label="recent runs"
              action={
                runs.length > 0 && (
                  <Link
                    to="/orchestration-runs"
                    className="text-ui text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  >
                    all runs
                  </Link>
                )
              }
            >
              {runsFailed ? (
                <DetailEmpty>run history could not be loaded.</DetailEmpty>
              ) : runs.length === 0 ? (
                <DetailEmpty>this orchestration has not run yet.</DetailEmpty>
              ) : (
                <DetailCard>
                  {runs.slice(0, RECENT_RUNS).map((run) => (
                    <Link
                      key={run.id}
                      to="/orchestration-runs/$runId"
                      params={{ runId: run.id }}
                      className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                    >
                      <RunStatusBadge status={run.status} />
                      <span className="ml-auto text-ui text-muted-foreground">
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

            <p className="text-ui text-muted-foreground">
              created <DateTooltip date={orchestration.created_at} /> &middot; updated{' '}
              <DateTooltip date={orchestration.updated_at} />
            </p>
          </>
        }
      >
        <DetailSection label="steps">
          {/* The declared order is what the controlplane executes, so the steps
              stay an ordered list, now drawn as one, on a numbered rail. */}
          {orchestration.steps.length === 0 ? (
            <DetailEmpty>this orchestration declares no steps.</DetailEmpty>
          ) : (
            <ol>
              {orchestration.steps.map((step, i) => (
                <StepRow
                  key={step.name}
                  step={step}
                  index={i}
                  last={i === orchestration.steps.length - 1}
                  agents={agents}
                  known={known}
                />
              ))}
            </ol>
          )}
        </DetailSection>
      </DetailColumns>
    </div>
  )
}

// A failed fetch must not read as a deleted orchestration: the operator would
// go looking in konfig.hcl for a workflow that is still declared there.
export function View() {
  const { orchestrationId } = useParams({ strict: false })
  const { data: orchestrations, isPending, isError } = useQuery(orchestrationsQuery())
  const { data: allRuns, isError: runsFailed } = useQuery(orchestrationRunsQuery())
  const { data: allSchedules } = useQuery(schedulesQuery())
  const { data: agents, isSuccess: fleetKnown } = useQuery(agentsQuery())
  const orchestration = orchestrations?.find((o) => o.id === orchestrationId)

  if (isPending) return <DetailSkeleton />
  // The shared card rather than a seventh hand-built copy of it: the wording of
  // "the request to the controlplane failed" had drifted into five variants
  // across the console, and this page carried one of them.
  if (isError)
    return (
      <DetailError backTo="/automation/orchestrations" backLabel="orchestrations">
        orchestrations could not be loaded
      </DetailError>
    )
  if (!orchestration)
    return (
      <DetailNotFound backTo="/automation/orchestrations" backLabel="orchestrations">
        orchestration not found
      </DetailNotFound>
    )

  const runs = (allRuns ?? []).filter((r) => r.orchestration_id === orchestration.id)
  const schedules = (allSchedules ?? []).filter(
    (s) => s.kind === 'orchestration' && s.target.orchestration_id === orchestration.id,
  )
  const steps = orchestration.steps.length
  const gated = orchestration.steps.filter((s) => s.require && s.require.length > 0).length

  return (
    <DetailPage
      backTo="/automation/orchestrations"
      backLabel="orchestrations"
      title={orchestration.name}
      actions={
        <>
          <RunNowButton orchestration={orchestration} />
          <Button size="sm" variant="outline" asChild>
            <Link to="/orchestration-runs">
              <History />
              runs
            </Link>
          </Button>
        </>
      }
      meta={[
        `${steps} step${steps === 1 ? '' : 's'}`,
        gated > 0 && `${gated} gated on an earlier step`,
        <>
          updated <DateTooltip date={orchestration.updated_at} />
        </>,
      ]}
    >
      <OrchestrationDetail
        orchestration={orchestration}
        runs={runs}
        runsFailed={runsFailed}
        schedules={schedules}
        agents={agents ?? []}
        known={fleetKnown}
      />
    </DetailPage>
  )
}
