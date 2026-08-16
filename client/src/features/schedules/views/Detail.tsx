import type { ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CalendarClock, ChevronRight, Clock, Server, Workflow } from 'lucide-react'
import type { Agent, Orchestration, Schedule } from '@/lib/api/types'
import { schedulesQuery } from '@/features/schedules/queries'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching } from '@/lib/selector'
import { describeCron } from '@/features/schedules/cron'
import { DateTooltip } from '@/components/DateTooltip'
import { SelectorCard } from '@/components/SelectorCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailCard,
  DetailCode,
  DetailEmpty,
  DetailGrid,
  DetailNotFound,
  DetailPage,
  DetailRow,
  DetailSection,
  DetailSkeleton,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'

// The chain this schedule sits in, with its own values in it: the clock, the
// schedule, and what firing sets off. The same three stages the automation hub
// draws generically, so a concrete schedule reads as an instance of the concept.
function stages(schedule: Schedule, orchestration?: Orchestration): FlowStage[] {
  const described = describeCron(schedule.cron)
  const { target } = schedule

  const effect: FlowStage =
    schedule.kind === 'orchestration'
      ? {
          label: orchestration?.name ?? target.orchestration_id ?? 'orchestration',
          hint: orchestration
            ? `${orchestration.steps.length} step${orchestration.steps.length === 1 ? '' : 's'}`
            : undefined,
          icon: Workflow,
        }
      : {
          label: `run ${target.function || 'no function set'}`,
          hint: target.selector?.requirements.length ? 'on matching agents' : 'on every agent',
          icon: Server,
        }

  return [
    { label: described ?? schedule.cron, hint: described ? schedule.cron : undefined, icon: Clock },
    { label: schedule.name, icon: CalendarClock, subject: true },
    effect,
  ]
}

function ScheduleDetail({
  schedule,
  orchestration,
  agents,
  known,
  fleetFailed,
}: {
  schedule: Schedule
  orchestration?: Orchestration
  agents: Agent[]
  known: boolean
  fleetFailed: boolean
}) {
  // A run schedule fans out to the agents its selector matches; one matching
  // nothing fires on an empty fleet every time it comes round.
  const matched =
    schedule.kind === 'run' && schedule.target.selector
      ? agentsMatching(schedule.target.selector, agents)
      : agents
  const { target } = schedule
  const args = target.args ?? {}
  const hasArgs = Object.keys(args).length > 0
  const described = describeCron(schedule.cron)

  // What firing does, in words. A schedule acts with nobody watching, so the
  // page says it plainly before listing the fields it was declared with.
  const effect: ReactNode =
    schedule.kind === 'orchestration' ? (
      <>
        starts the{' '}
        {orchestration ? (
          <Link
            to="/orchestrations/$orchestrationId"
            params={{ orchestrationId: orchestration.id }}
            className="underline underline-offset-4 hover:text-foreground"
          >
            {orchestration.name}
          </Link>
        ) : (
          <code className="break-all text-xs">{target.orchestration_id ?? '—'}</code>
        )}{' '}
        orchestration, which records a run
      </>
    ) : (
      <>
        runs the <code className="text-xs">{target.function || '—'}</code> function on the agents it
        matches
        {known && (
          <>
            {' '}
            (<span className="tabular-nums">{matched.length}</span> right now)
          </>
        )}
      </>
    )

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(schedule, orchestration)}>
        <p>
          {described ? (
            <>
              fires <span className="text-foreground">{described}</span>
            </>
          ) : (
            <>
              fires on <code className="text-xs">{schedule.cron}</code>
            </>
          )}
          , matched to the minute in the controlplane&apos;s own local time, and {effect}.
        </p>
      </FlowPanel>

      <DetailGrid>
        <DetailSection label="target">
          {schedule.kind === 'orchestration' ? (
            orchestration ? (
              <DetailCard>
                <Link
                  to="/orchestrations/$orchestrationId"
                  params={{ orchestrationId: orchestration.id }}
                  className="group flex items-center gap-3 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="min-w-0 truncate font-medium">{orchestration.name}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {orchestration.steps.length} step
                    {orchestration.steps.length === 1 ? '' : 's'}
                  </span>
                  <ChevronRight
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                  />
                </Link>
              </DetailCard>
            ) : (
              <DetailCard>
                <DetailRow label="orchestration">
                  <code className="break-all text-xs font-normal">
                    {schedule.target.orchestration_id ?? '—'}
                  </code>
                </DetailRow>
              </DetailCard>
            )
          ) : (
            <DetailCard>
              <DetailRow label="function">
                <code className="break-all text-xs font-normal">{target.function || '—'}</code>
              </DetailRow>
              {target.batch && (
                <DetailRow label="batch">
                  <code className="text-xs font-normal">{target.batch}</code>
                </DetailRow>
              )}
            </DetailCard>
          )}
        </DetailSection>

        <DetailSection label="schedule">
          <DetailCard>
            {/* The expression and its reading, one above the other: an operator
                comparing this page against konfig.hcl needs the characters, and
                one asking "does this run tonight?" needs the sentence. */}
            <DetailRow label="cron">
              <code className="break-all text-xs font-normal">{schedule.cron}</code>
            </DetailRow>
            {described && (
              <DetailRow label="fires">
                <span className="font-normal">{described}</span>
              </DetailRow>
            )}
            <DetailRow label="kind">
              <Badge variant="secondary">{schedule.kind}</Badge>
            </DetailRow>
            <DetailRow label="last run">
              {schedule.last_run_at ? (
                <span className="font-normal">
                  <DateTooltip date={schedule.last_run_at} />
                </span>
              ) : (
                <span className="font-normal text-muted-foreground">never</span>
              )}
            </DetailRow>
          </DetailCard>
        </DetailSection>

        {schedule.kind === 'run' && (
          <DetailSection
            label="agents"
            action={
              known && (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {matched.length} of {agents.length}
                </span>
              )
            }
          >
            {target.selector ? (
              <SelectorCard selector={target.selector} subject="this schedule" />
            ) : (
              <DetailEmpty>
                no selector: this schedule runs on every agent in the organisation.
              </DetailEmpty>
            )}
            {/* A caution, not a failure: the schedule is valid and will fire, it
                just has nothing to fire at. --warning carries that distinction;
                before the token existed this had to borrow --destructive, which
                overstated it. */}
            {known && matched.length === 0 && (
              <p className="mt-2 flex items-baseline gap-1.5 text-xs text-warning">
                <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
                no agent matches, so each firing runs on nothing
              </p>
            )}
            {/* Without the fleet the match count is unknowable, and a silent gap
                reads as "matches everything", the riskiest thing to assume of a
                schedule that fires on its own. */}
            {!known && (
              <p className="mt-2 text-xs text-muted-foreground">
                {fleetFailed
                  ? 'could not load the fleet, so the agents this schedule fires on are unknown.'
                  : 'loading the fleet to work out which agents this schedule fires on…'}
              </p>
            )}
          </DetailSection>
        )}

        {hasArgs && (
          <DetailSection label="args">
            <DetailCode language="json">{JSON.stringify(args, null, 2)}</DetailCode>
          </DetailSection>
        )}
      </DetailGrid>

      <p className="text-xs text-muted-foreground">
        created <DateTooltip date={schedule.created_at} /> &middot; updated{' '}
        <DateTooltip date={schedule.updated_at} />
      </p>
    </div>
  )
}

export function View() {
  const { scheduleId } = useParams({ strict: false })
  const { data: schedules, isPending, isError } = useQuery(schedulesQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())
  const schedule = schedules?.find((s) => s.id === scheduleId)

  if (isPending) return <DetailSkeleton />
  // A failed schedule list must not be reported as a deleted schedule: the
  // operator would go looking in the git repo for something still declared
  // there, instead of retrying a controlplane that is down.
  if (isError)
    return (
      <Card className="flex flex-col items-center gap-2 py-16 text-center">
        <p className="font-medium">schedules could not be loaded</p>
        <p className="text-sm text-muted-foreground">
          the request to the controlplane failed.{' '}
          <Link to="/automation/schedules" className="underline underline-offset-4">
            back to schedules
          </Link>
        </p>
      </Card>
    )
  if (!schedule)
    return (
      <DetailNotFound backTo="/automation/schedules" backLabel="schedules">
        schedule not found
      </DetailNotFound>
    )

  const orchestration = orchestrations?.find((o) => o.id === schedule.target.orchestration_id)
  const described = describeCron(schedule.cron)

  return (
    <DetailPage
      backTo="/automation/schedules"
      backLabel="schedules"
      title={schedule.name}
      badges={<Badge variant="secondary">{schedule.kind}</Badge>}
      meta={[
        described ?? <code className="break-all text-xs">{schedule.cron}</code>,
        schedule.last_run_at ? (
          <>
            last run <DateTooltip date={schedule.last_run_at} />
          </>
        ) : (
          'never run'
        ),
        <>
          updated <DateTooltip date={schedule.updated_at} />
        </>,
      ]}
    >
      <ScheduleDetail
        schedule={schedule}
        orchestration={orchestration}
        agents={agents ?? []}
        known={fleetKnown}
        fleetFailed={fleetFailed}
      />
    </DetailPage>
  )
}
