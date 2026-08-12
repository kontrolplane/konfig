import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import type { OrchestrationRun, OrchestrationRunStatus } from '@/lib/api/types'
import { orchestrationRunsQuery } from '@/lib/queries/orchestrations'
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

// statusVariant maps a run's status to a Badge variant.
function statusVariant(run: OrchestrationRun): 'default' | 'secondary' | 'destructive' {
  if (run.status === 'succeeded') return 'default'
  if (run.status === 'running') return 'secondary'
  return 'destructive'
}

// How far a run got: steps that finished one way or another, over the total.
function progress(run: OrchestrationRun): string {
  const done = run.steps.filter((s) => s.status !== 'pending' && s.status !== 'running').length
  return `${done}/${run.steps.length}`
}

export function View() {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<OrchestrationRunStatus | 'all'>('all')
  const { data: runs, isLoading } = useQuery(orchestrationRunsQuery())

  // Runs accumulate, and the one being looked for is usually a failure or a
  // named orchestration — the same filter pair the agents list uses.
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
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {!isLoading && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={History}
                title="no runs yet"
                hint="trigger an orchestration, or wait for a schedule to fire one."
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
                  <Badge variant={statusVariant(run)}>{run.status}</Badge>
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
