import type { ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CalendarClock, ChevronRight, Clock, Server, Workflow } from 'lucide-react'
import type { Agent, Orchestration, Schedule } from '@/lib/api/types'
import { schedulesQuery } from '@/features/schedules/queries'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching } from '@/lib/selector'
import { parseCron } from '@/features/schedules/cron'
import { ControlplaneTime, NextRun } from '@/features/schedules/NextRun'
import { DateTooltip } from '@/components/DateTooltip'
import { SelectorCard } from '@/components/SelectorCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailCard,
  DetailCode,
  DetailEmpty,
  DetailError,
  DetailGrid,
  DetailNotFound,
  DetailPage,
  DetailRow,
  DetailSection,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'

// The chain this schedule sits in, with its own values in it: the clock, the
// schedule, and what firing sets off. The same three stages the automation hub
// draws generically, so a concrete schedule reads as an instance of the concept.
function stages(schedule: Schedule, orchestration?: Orchestration): FlowStage[] {
  const { description } = parseCron(schedule.cron)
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
    {
      label: description ?? schedule.cron,
      hint: description ? schedule.cron : undefined,
      icon: Clock,
    },
    { label: schedule.name, icon: CalendarClock, subject: true },
    effect,
  ]
}

// A run schedule fans out to the agents its selector matches; one matching
// nothing fires on an empty fleet every time it comes round.
//
// What firing does, in words. A schedule acts with nobody watching, so the page
// says it plainly before listing the fields it was declared with.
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
  const matched =
    schedule.kind === 'run' && schedule.target.selector
      ? agentsMatching(schedule.target.selector, agents)
      : agents
  const { target } = schedule
  const args = target.args ?? {}
  const hasArgs = Object.keys(args).length > 0
  const { valid, description } = parseCron(schedule.cron)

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
          <code className="break-all text-ui">{target.orchestration_id ?? '—'}</code>
        )}{' '}
        orchestration, which records a run
      </>
    ) : (
      <>
        runs the <code className="text-ui">{target.function || '—'}</code> function on the agents it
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
          {description ? (
            <>
              fires <span className="text-foreground">{description}</span>
            </>
          ) : (
            <>
              fires on <code className="text-ui">{schedule.cron}</code>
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
                {/* focus-ring-inset rather than the ring triple this row used to
                    spell out: index.css defines the utility at ring-3/50 exactly
                    because hand-built rows drifted to ring-2, so tabbing from a
                    ui/ primitive into this one visibly changed the ring. */}
                <Link
                  to="/orchestrations/$orchestrationId"
                  params={{ orchestrationId: orchestration.id }}
                  className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                >
                  <span className="min-w-0 truncate font-medium">{orchestration.name}</span>
                  <span className="ml-auto shrink-0 text-ui text-muted-foreground">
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
                  <code className="break-all text-ui font-normal">
                    {schedule.target.orchestration_id ?? '—'}
                  </code>
                </DetailRow>
              </DetailCard>
            )
          ) : (
            <DetailCard>
              <DetailRow label="function">
                <code className="break-all text-ui font-normal">{target.function || '—'}</code>
              </DetailRow>
              {target.batch && (
                <DetailRow label="batch">
                  <code className="text-ui font-normal">{target.batch}</code>
                </DetailRow>
              )}
            </DetailCard>
          )}
        </DetailSection>

        <DetailSection label="schedule">
          <DetailCard>
            {/* The expression and its reading, one above the other: an operator
                comparing this page against konfig.hcl needs the characters, and
                one asking "does this run tonight?" needs the sentence.
                The kind used to sit here too, a second copy of the badge in the
                title row on the same screen, while the flow panel above already
                draws the distinction. */}
            <DetailRow label="cron">
              <code className="break-all text-ui font-normal">{schedule.cron}</code>
            </DetailRow>
            {description && (
              <DetailRow label="fires">
                {/* The clock is named here because it is not the reader's: the
                    cron is matched in the controlplane's local time while the
                    row two below renders last_run_at in the browser's, and until
                    this page had said so the two sat unlabelled on one screen. */}
                <span className="font-normal">
                  {description}
                  <ControlplaneTime />
                </span>
              </DetailRow>
            )}
            {/* Above "last run", because it is the question this page exists to
                answer: what a timetable is read for is the firing that has not
                happened yet. */}
            <DetailRow label="next run">
              <span className="font-normal">
                <NextRun cron={schedule.cron} />
              </span>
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
          {/* An expression the controlplane's parser rejects is not an unusual
              schedule, it is a dead one: the sync logs it and skips it, so it
              never fires again. Both used to render as the same bare expression
              in an ordinary-looking row, and the only clue was a `last run` of
              "never" - which is also what a schedule declared this morning
              shows. */}
          {!valid && (
            <p className="mt-2 flex items-baseline gap-1.5 text-ui text-warning">
              <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
              invalid expression: the controlplane cannot parse this, so this schedule never fires
            </p>
          )}
        </DetailSection>

        {schedule.kind === 'run' && (
          <DetailSection
            label="agents"
            action={
              known && (
                <span className="text-ui tabular-nums text-muted-foreground">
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
              <p className="mt-2 flex items-baseline gap-1.5 text-ui text-warning">
                <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
                no agent matches, so each firing runs on nothing
              </p>
            )}
            {/* Without the fleet the match count is unknowable, and a silent gap
                reads as "matches everything", the riskiest thing to assume of a
                schedule that fires on its own. */}
            {!known && (
              <p className="mt-2 text-ui text-muted-foreground">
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

      {/* Where the off switch is. types.Schedule carries no enabled flag, so
          there is genuinely no toggle to build - but this page is a full page
          outside the /automation hub, so the operator never reads the hub's line
          about everything here being declared in git, and someone watching a
          schedule misfire at 03:00 was left with no answer to "how do I stop
          this" at all. */}
      <p className="text-ui text-muted-foreground">
        declared in your git source&apos;s <code className="text-ui">konfig.hcl</code> and
        reconciled on sync: change or remove its <code className="text-ui">schedule</code> block
        there, as it cannot be paused from the console.{' '}
        <Link to="/source" className="prose-link">
          git source
        </Link>
      </p>

      <p className="text-ui text-muted-foreground">
        created <DateTooltip date={schedule.created_at} /> &middot; updated{' '}
        <DateTooltip date={schedule.updated_at} />
      </p>
    </div>
  )
}

// A failed schedule list must not be reported as a deleted schedule: the
// operator would go looking in the git repo for something still declared there,
// instead of retrying a controlplane that is down.
export function View() {
  const { scheduleId } = useParams({ strict: false })
  const { data: schedules, isPending, isError } = useQuery(schedulesQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())
  const schedule = schedules?.find((s) => s.id === scheduleId)

  // The page keeps its chrome while it loads rather than swapping itself for a
  // standalone skeleton: the back link and title row used to vanish and then
  // reappear, and the skeleton drew the two-column body of DetailColumns while
  // this page's body is a three-up DetailGrid - a picture of a different page,
  // which relaid out the moment the data landed.
  if (isPending)
    return (
      <DetailPage
        backTo="/automation/schedules"
        backLabel="schedules"
        loading
        meta={[<Skeleton key="meta" className="h-4 w-72" />]}
      >
        <DetailGrid>
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </DetailGrid>
      </DetailPage>
    )

  // DetailError rather than a fourth hand-rolled copy of this card: it says the
  // same sentence in the same words as every other detail page, and now carries
  // the back link the hand-rolled version was keeping it out of the shared
  // component for.
  if (isError)
    return (
      <DetailError backTo="/automation/schedules" backLabel="schedules">
        schedules could not be loaded
      </DetailError>
    )

  if (!schedule)
    return (
      <DetailNotFound backTo="/automation/schedules" backLabel="schedules">
        schedule not found
      </DetailNotFound>
    )

  const orchestration = orchestrations?.find((o) => o.id === schedule.target.orchestration_id)
  const { description } = parseCron(schedule.cron)

  return (
    <DetailPage
      backTo="/automation/schedules"
      backLabel="schedules"
      title={schedule.name}
      badges={<Badge variant="secondary">{schedule.kind}</Badge>}
      meta={[
        // Labelled with its verb: the other two entries say what they are
        // ("last run …", "updated …") and this one was a naked "every day at
        // 03:00" the reader had to identify from its neighbours.
        <>
          fires {description ?? <code className="break-all text-ui">{schedule.cron}</code>}
          {description && <ControlplaneTime />}
        </>,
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
