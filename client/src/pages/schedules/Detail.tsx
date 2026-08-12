import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight } from 'lucide-react'
import type { Agent, Orchestration, Schedule } from '@/lib/api/types'
import { schedulesQuery } from '@/lib/queries/schedules'
import { orchestrationsQuery } from '@/lib/queries/orchestrations'
import { agentsQuery } from '@/lib/queries/agents'
import { agentsMatching } from '@/lib/selector'
import { DateTooltip } from '@/components/DateTooltip'
import { SelectorCard } from '@/components/SelectorCard'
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

function ScheduleDetail({
  schedule,
  orchestration,
  agents,
  known,
}: {
  schedule: Schedule
  orchestration?: Orchestration
  agents: Agent[]
  known: boolean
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

  return (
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
          <DetailRow label="cron">
            <code className="text-xs font-normal">{schedule.cron}</code>
          </DetailRow>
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
              no selector &mdash; this schedule runs on every agent in the organisation.
            </DetailEmpty>
          )}
          {known && matched.length === 0 && (
            <p className="mt-2 flex items-baseline gap-1.5 text-xs text-amber-600 dark:text-amber-500">
              <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
              no agent matches, so each firing runs on nothing
            </p>
          )}
        </DetailSection>
      )}

      {hasArgs && (
        <DetailSection label="args">
          <DetailCode language="json">{JSON.stringify(args, null, 2)}</DetailCode>
        </DetailSection>
      )}

      <p className="text-xs text-muted-foreground">
        created <DateTooltip date={schedule.created_at} /> &middot; updated{' '}
        <DateTooltip date={schedule.updated_at} />
      </p>
    </DetailGrid>
  )
}

export function View() {
  const { scheduleId } = useParams({ strict: false })
  const { data: schedules, isPending } = useQuery(schedulesQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())
  const { data: agents, isSuccess: fleetKnown } = useQuery(agentsQuery())
  const schedule = schedules?.find((s) => s.id === scheduleId)

  if (isPending) return <DetailSkeleton />
  if (!schedule)
    return (
      <DetailNotFound backTo="/automation/schedules" backLabel="schedules">
        schedule not found
      </DetailNotFound>
    )

  const orchestration = orchestrations?.find((o) => o.id === schedule.target.orchestration_id)

  return (
    <DetailPage
      backTo="/automation/schedules"
      backLabel="schedules"
      title={schedule.name}
      badges={<Badge variant="secondary">{schedule.kind}</Badge>}
      meta={[
        <code className="text-xs">{schedule.cron}</code>,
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
      />
    </DetailPage>
  )
}
