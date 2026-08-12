import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock } from 'lucide-react'
import { schedulesQuery } from '@/lib/queries/schedules'
import { scheduleTarget } from '@/lib/schedule'
import { orchestrationsQuery } from '@/lib/queries/orchestrations'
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

const COLUMNS = 6

export function View() {
  const [search, setSearch] = useState('')
  const { data: schedules, isLoading } = useQuery(schedulesQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())

  const query = search.trim().toLowerCase()
  const all = schedules ?? []
  const shown = all.filter(
    (s) =>
      query === '' ||
      s.name.toLowerCase().includes(query) ||
      s.cron.toLowerCase().includes(query) ||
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
              <TableHead>cron</TableHead>
              <TableHead>kind</TableHead>
              <TableHead>target</TableHead>
              <TableHead>last run</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {!isLoading && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={CalendarClock}
                title="no schedules yet"
                hint="declare schedules in your config repo's konfig.hcl; the controlplane syncs them here."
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
                  <code className="text-xs text-muted-foreground">{schedule.cron}</code>
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{schedule.kind}</Badge>
                </TableCell>
                <RowFill>
                  <code className="text-xs text-muted-foreground">
                    {scheduleTarget(schedule, orchestrations) || '—'}
                  </code>
                </RowFill>
                <TableCell className="text-muted-foreground">
                  {schedule.last_run_at ? <DateTooltip date={schedule.last_run_at} /> : 'never'}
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
