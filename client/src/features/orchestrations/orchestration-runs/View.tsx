import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import type { OrchestrationRun, OrchestrationRunStatus } from '@/lib/api/types'
import { orchestrationRunsQuery } from '@/features/orchestrations/queries'
import { durationBetween, formatDuration } from '@/features/orchestrations/duration'
import { StepProgress } from '@/features/orchestrations/StepProgress'
import { PageHeader } from '@/components/PageHeader'
import { FleetFlow } from '@/components/FleetFlow'
import { DateTooltip } from '@/components/DateTooltip'
import { Pagination } from '@/components/Pagination'
import { RunStatusBadge } from '@/components/StatusBadge'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const COLUMNS = 6

const STATUSES: OrchestrationRunStatus[] = ['running', 'succeeded', 'failed']

// The status badge is the shared RunStatusBadge: the orchestrations list held a
// verbatim copy of the same map, so a retune of either changed half the
// console's outcomes and left the other half behind.

// Runs are append-only history, like jobs and audit, and both of those paginate.
// api.orchestrations.runs() takes no page parameter, so the slicing is done here
// rather than on the controlplane: the whole history is already in memory, and
// the point of the pager is that a fleet with a year of runs does not render a
// thousand rows into one table.
const LIMIT = 25

// How far a run got: steps that finished one way or another.
function settled(run: OrchestrationRun): number {
  return run.steps.filter((s) => s.status !== 'pending' && s.status !== 'running').length
}

// How long it ran. A settled run has both ends; a live one counts up from its
// start, which the list's poll re-renders. There was no duration column at all
// before, on either of the two pages that show a fan-out - the one question
// after "did it work" had no answer anywhere in the console.
function took(run: OrchestrationRun): string | undefined {
  if (run.status === 'running')
    return formatDuration(Date.now() - new Date(run.created_at).getTime())
  return durationBetween(run.created_at, run.updated_at)
}

// Runs accumulate, and the one being looked for is usually a failure or a named
// orchestration: the same filter pair the agents list uses.
export function View() {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<OrchestrationRunStatus | 'all'>('all')
  const { data: runs, isLoading, isError } = useQuery(orchestrationRunsQuery())

  const all = runs ?? []
  const query = search.trim().toLowerCase()
  const shown = all.filter(
    (run) =>
      (status === 'all' || run.status === status) &&
      (query === '' || run.name.toLowerCase().includes(query)),
  )
  const hasFilter = query !== '' || status !== 'all'

  const [page, setPage] = useState(0)
  // Narrowing while on page 4 would otherwise land on a page past the end of the
  // filtered set, which reads as "no runs" rather than "you are past the end".
  useEffect(() => setPage(0), [query, status])
  const paged = useMemo(() => shown.slice(page * LIMIT, (page + 1) * LIMIT), [shown, page])

  return (
    <div>
      <PageHeader
        title="orchestration runs"
        count={all.length}
        description="every execution of an orchestration, newest first."
      />

      <FleetFlow subject="runs" className="mb-6" />

      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search runs">
          <Select
            value={status}
            onValueChange={(v) => setStatus(v as OrchestrationRunStatus | 'all')}
          >
            <SelectTrigger className="h-8 w-40" aria-label="filter by status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">all statuses</SelectItem>
              {STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ListSearch>
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>orchestration</TableHead>
              <TableHead>steps</TableHead>
              <TableHead>status</TableHead>
              <TableHead>started</TableHead>
              <TableHead className="text-right">took</TableHead>
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {/* A controlplane that cannot be reached would otherwise look
                exactly like a fleet that has never run an orchestration. */}
            {!isLoading && isError && <ListError colSpan={COLUMNS} subject="runs" />}

            {!isLoading && !isError && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={History}
                title="no runs yet"
                hint="runs appear here once an orchestration fires, from the konfig cli or a schedule."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && hasFilter && (
              <ListNoMatches colSpan={COLUMNS} label="runs" />
            )}

            {paged.map((run) => (
              <RowLink key={run.id} to="/orchestration-runs/$runId" params={{ runId: run.id }}>
                <RowName to="/orchestration-runs/$runId" params={{ runId: run.id }}>
                  {run.name}
                </RowName>
                {/* The same geometry the run detail draws, so a fan-out reads
                    the same on the list it is found in and the page it opens
                    into. The count stays beside it: the bar is aria-hidden and
                    a width is not a number. */}
                <RowFill>
                  <span className="flex items-center gap-2.5">
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {settled(run)}/{run.steps.length} complete
                    </span>
                    <StepProgress
                      value={settled(run)}
                      total={run.steps.length}
                      status={run.status}
                      className="w-16 shrink-0"
                    />
                  </span>
                </RowFill>
                <TableCell>
                  <RunStatusBadge status={run.status} />
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <DateTooltip date={run.created_at} />
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {took(run) ?? <span className="text-muted-foreground/50">&mdash;</span>}
                </TableCell>
                <RowChevron />
              </RowLink>
            ))}
          </TableBody>
        </Table>
      </ListCard>

      <Pagination page={page} limit={LIMIT} total={shown.length} onPageChange={setPage} />
    </div>
  )
}
