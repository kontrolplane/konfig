import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import type { OrchestrationRun } from '@/lib/api/types'
import { orchestrationRunsQuery } from '@/lib/queries/orchestrations'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// statusVariant maps a run's status to a Badge variant.
function statusVariant(run: OrchestrationRun): 'default' | 'secondary' | 'destructive' {
  if (run.status === 'succeeded') return 'default'
  if (run.status === 'running') return 'secondary'
  return 'destructive'
}

export function View() {
  const { data: runs, isLoading } = useQuery(orchestrationRunsQuery())

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">orchestration runs</h1>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>orchestration</TableHead>
              <TableHead>status</TableHead>
              <TableHead>started</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell colSpan={3} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {!isLoading && (!runs || runs.length === 0) && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={3} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <History className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no runs yet</p>
                      <p className="text-sm text-muted-foreground">
                        run an orchestration to see it here.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              runs?.map((run) => (
                <TableRow key={run.id}>
                  <TableCell className="px-4 py-3">
                    <Link
                      to="/orchestration-runs/$runId"
                      params={{ runId: run.id }}
                      className="font-medium hover:underline"
                    >
                      {run.name}
                    </Link>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <Badge variant={statusVariant(run)}>{run.status}</Badge>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {new Date(run.created_at).toLocaleString()}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
