import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CalendarClock } from 'lucide-react'
import type { Schedule } from '@/lib/api/types'
import { schedulesQuery } from '@/features/schedules/queries'
import { scheduleTarget } from '@/features/schedules/schedule'
import { parseCron } from '@/features/schedules/cron'
import { NextRun } from '@/features/schedules/NextRun'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import {
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  ListTable,
  type ListColumn,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { TableCell } from '@/components/ui/table'

// The columns as a description rather than as markup, so the header, the
// loading skeleton and every state row's colSpan are the same answer. The
// skeleton in particular was three full-width bars in front of a five-column
// table: nothing about the shape that was coming.
//
// The chevron column carries an affordance rather than data, so it has no label
// and announces nothing.
const COLUMNS: ListColumn[] = [
  { label: 'name' },
  { label: 'when' },
  { label: 'fires' },
  { label: 'next run' },
  { label: 'last run' },
  { width: 'w-10' },
]

const SPAN = COLUMNS.length

// When it fires, in words, with the expression underneath: the sentence is what
// an operator scans a timetable for, and the cron is what they compare against
// the manifest.
//
// One type rule across all three branches: the cell's first line is the reading
// at the row's own size, and the expression repeated underneath is the smaller
// muted echo of it. An expression with no sentence *is* the reading, so it takes
// the first line rather than the echo - which is why it is not text-2xs here.
// Before this was stated, the same cron rendered at two sizes in two rows of one
// table depending only on whether it could be phrased.
function When({ cron }: { cron: string }) {
  const { valid, description } = parseCron(cron)

  // An invalid expression is not an unusual one. The controlplane logs it and
  // skips the schedule forever, so it silently never fires again - and this row
  // used to be indistinguishable from a schedule with an exotic but working
  // cron, both rendering as the bare expression with a `last run` of em dash.
  if (!valid)
    return (
      <span className="flex flex-col gap-0.5">
        <span className="flex items-baseline gap-1.5 text-sm text-warning">
          <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
          invalid expression, never fires
        </span>
        <code className="text-2xs text-muted-foreground">{cron}</code>
      </span>
    )

  if (!description) return <code className="text-sm">{cron}</code>

  return (
    <span className="flex flex-col gap-0.5">
      <span className="text-sm">{description}</span>
      <code className="text-2xs text-muted-foreground">{cron}</code>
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
      {/* The reveal is a HintTooltip rather than a native `title`: `title` is
          keyboard-unreachable, arrives after a browser-owned delay, and bypasses
          the console's disable-tooltips preference. */}
      {target ? (
        <HintTooltip hint={target} underline={false} className="min-w-0 truncate">
          <code className="text-ui text-muted-foreground">{target}</code>
        </HintTooltip>
      ) : (
        <span className="text-muted-foreground/50">&mdash;</span>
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
      (parseCron(s.cron).description ?? '').toLowerCase().includes(query) ||
      scheduleTarget(s, orchestrations).toLowerCase().includes(query),
  )

  return (
    <div>
      {/* Rendered while loading too, empty: as `all.length > 0` alone the
          toolbar was absent under the skeleton and then pushed the whole table
          down when the data landed, which is the shift a skeleton exists to
          prevent. */}
      {(isLoading || all.length > 0) && (
        <ListSearch value={search} onChange={setSearch} placeholder="search schedules" />
      )}

      <ListTable columns={COLUMNS}>
        {isLoading && <ListLoading columns={COLUMNS} />}

        {/* A failed fetch is not an empty timetable: "no schedules yet" would
            send an operator to their konfig.hcl instead of to the
            controlplane they cannot reach. */}
        {!isLoading && isError && <ListError colSpan={SPAN} subject="schedules" />}

        {!isLoading && !isError && all.length === 0 && (
          <ListEmpty
            colSpan={SPAN}
            icon={CalendarClock}
            title="no schedules yet"
            hint="a schedule fires a function or an orchestration on a cron. declare one as a schedule block in your config repo's konfig.hcl; the controlplane syncs it here."
          />
        )}

        {!isLoading && all.length > 0 && shown.length === 0 && (
          <ListNoMatches colSpan={SPAN} label="schedules" />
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
            {/* The column the page was missing: a timetable is read for the
                firing that has not happened yet, and "last run 9h ago" on a
                nightly schedule made the reader do the cron arithmetic
                themselves. The clock it is on is named in the cell's own hint,
                because it is the controlplane's and not theirs. */}
            <TableCell className="text-sm">
              <NextRun cron={schedule.cron} passthrough />
            </TableCell>
            {/* A schedule declared but not yet fired has no timestamp, so it
                reads as a dash like the other no-value columns; the detail
                page is where "never run" is spelled out. */}
            <TableCell className="text-muted-foreground">
              {schedule.last_run_at ? (
                <DateTooltip date={schedule.last_run_at} />
              ) : (
                <span className="text-muted-foreground/50">&mdash;</span>
              )}
            </TableCell>
            <RowChevron />
          </RowLink>
        ))}
      </ListTable>
    </div>
  )
}
