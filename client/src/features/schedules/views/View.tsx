import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock } from 'lucide-react'
import type { Schedule } from '@/lib/api/types'
import { schedulesQuery } from '@/features/schedules/queries'
import { scheduleTarget } from '@/features/schedules/schedule'
import { describeCron } from '@/features/schedules/cron'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { DateTooltip } from '@/components/DateTooltip'
import {
  ListCard,
  ListEmpty,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const COLUMNS = 5

// When it fires, in words, with the expression underneath: the sentence is what
// an operator scans a timetable for, and the cron is what they compare against
// the manifest. An expression too unusual to phrase keeps the expression alone.
function When({ cron }: { cron: string }) {
  const described = describeCron(cron)

  if (!described) return <code className="text-xs">{cron}</code>

  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-sm">{described}</span>
      <code className="text-[11px] text-muted-foreground">{cron}</code>
    </span>
  )
}

// What fires: an orchestration by name, or a function fanned out to the agents
// the schedule's selector matches. The kind badge labels which of the two it is,
// so the old standalone "kind" column no longer has to be read together with a
// target it did not explain.
function Fires({ schedule, target }: { schedule: Schedule; target: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Badge variant="secondary" className="shrink-0">
        {schedule.kind === 'orchestration' ? 'orchestration' : 'function'}
      </Badge>
      {target ? (
        <code className="min-w-0 truncate text-xs text-muted-foreground" title={target}>
          {target}
        </code>
      ) : (
        <span className="text-muted-foreground/40">&mdash;</span>
      )}
    </span>
  )
}

export function View() {
  const [search, setSearch] = useState('')
  const { data: schedules, isLoading, isError } = useQuery(schedulesQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())

  const query = search.trim().toLowerCase()
  const all = schedules ?? []
  const shown = all.filter(
    (s) =>
      query === '' ||
      s.name.toLowerCase().includes(query) ||
      s.cron.toLowerCase().includes(query) ||
      (describeCron(s.cron) ?? '').toLowerCase().includes(query) ||
      scheduleTarget(s, orchestrations).toLowerCase().includes(query),
  )

  return (
    <div>
      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search schedules" />
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>when</TableHead>
              <TableHead>fires</TableHead>
              <TableHead>last run</TableHead>
              {/* The chevron column is an affordance, not data, so it stays out
                  of the header row a screen reader announces. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {/* A failed fetch is not an empty timetable: "no schedules yet" would
                send an operator to their konfig.hcl instead of to the
                controlplane they cannot reach. */}
            {!isLoading && isError && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={COLUMNS}
                  className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
                >
                  schedules could not be loaded; the request to the controlplane failed.
                </TableCell>
              </TableRow>
            )}

            {!isLoading && !isError && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={CalendarClock}
                title="no schedules yet"
                hint="a schedule fires a function or an orchestration on a cron. declare one as a schedule block in your config repo's konfig.hcl; the controlplane syncs it here."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="schedules" />
            )}

            {shown.map((schedule) => (
              <RowLink
                key={schedule.id}
                to="/schedules/$scheduleId"
                params={{ scheduleId: schedule.id }}
              >
                <RowName to="/schedules/$scheduleId" params={{ scheduleId: schedule.id }}>
                  {schedule.name}
                </RowName>
                <TableCell>
                  <When cron={schedule.cron} />
                </TableCell>
                {/* An orchestration we have not synced yet falls back to its id,
                    which truncates in the cell, so the full value stays readable
                    on hover rather than being lost with it. */}
                <RowFill>
                  <Fires schedule={schedule} target={scheduleTarget(schedule, orchestrations)} />
                </RowFill>
                {/* A schedule declared but not yet fired has no timestamp, so it
                    reads as a dash like the other no-value columns; the detail
                    page is where "never run" is spelled out. */}
                <TableCell className="text-muted-foreground">
                  {schedule.last_run_at ? (
                    <DateTooltip date={schedule.last_run_at} />
                  ) : (
                    <span className="text-muted-foreground/40">&mdash;</span>
                  )}
                </TableCell>
                <RowChevron />
              </RowLink>
            ))}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  )
}
