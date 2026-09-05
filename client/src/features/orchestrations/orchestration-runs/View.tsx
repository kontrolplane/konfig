import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import type { OrchestrationRun, OrchestrationRunStatus } from '@/lib/api/types'
import { orchestrationRunsQuery } from '@/features/orchestrations/queries'
import { PageHeader } from '@/components/PageHeader'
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

const COLUMNS = 5

const STATUSES: OrchestrationRunStatus[] = ['running', 'succeeded', 'failed']

// The same colour language as StatusBadge uses for agents and tasks, so a
// failure reads as a failure wherever an operator lands in the console.
const statusVariant: Record<OrchestrationRunStatus, 'success' | 'info' | 'error'> = {
  succeeded: 'success',
  running: 'info',
  // `error`, not `destructive`: the two render identically, but keeping all three
  // in the outcome family matches this run's detail page, so a failure does not
  // change appearance when an operator clicks through from the list.
  failed: 'error',
}

// How far a run got: steps that finished one way or another, over the total.
function progress(run: OrchestrationRun): string {
  const done = run.steps.filter((s) => s.status !== 'pending' && s.status !== 'running').length
  return `${done}/${run.steps.length}`
}

export function View() {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<OrchestrationRunStatus | 'all'>('all')
  const { data: runs, isLoading, isError } = useQuery(orchestrationRunsQuery())

  // Runs accumulate, and the one being looked for is usually a failure or a
  // named orchestration: the same filter pair the agents list uses.
  const all = runs ?? []
  const query = search.trim().toLowerCase()
  const shown = all.filter(
    (run) =>
      (status === 'all' || run.status === status) &&
      (query === '' || run.name.toLowerCase().includes(query)),
  )
  const hasFilter = query !== '' || status !== 'all'

  return (
    <div>
      <PageHeader
        title="orchestration runs"
        count={all.length}
        description="every execution of an orchestration, newest first."
      />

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
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {/* A controlplane that cannot be reached would otherwise look
                exactly like a fleet that has never run an orchestration. */}
            {isError && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={COLUMNS}
                  className="py-10 text-center text-sm text-muted-foreground"
                >
                  could not load runs. the controlplane did not answer.
                </TableCell>
              </TableRow>
            )}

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

            {shown.map((run) => (
              <RowLink key={run.id} to="/orchestration-runs/$runId" params={{ runId: run.id }}>
                <RowName to="/orchestration-runs/$runId" params={{ runId: run.id }}>
                  {run.name}
                </RowName>
                <RowFill>
                  <span className="tabular-nums text-muted-foreground">
                    {progress(run)} complete
                  </span>
                </RowFill>
                <TableCell>
                  <Badge variant={statusVariant[run.status]}>{run.status}</Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <DateTooltip date={run.created_at} />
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
