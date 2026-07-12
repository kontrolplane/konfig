import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { orchestrationRunQuery } from '@/lib/queries/orchestrations'
import type { OrchestrationRunStatus, StepStatus } from '@/lib/api/types'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const runVariant: Record<OrchestrationRunStatus, 'default' | 'secondary' | 'destructive'> = {
  succeeded: 'default',
  running: 'secondary',
  failed: 'destructive',
}

const stepVariant: Record<StepStatus, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  succeeded: 'default',
  running: 'secondary',
  pending: 'secondary',
  failed: 'destructive',
  skipped: 'outline',
}

export function View() {
  const { runId } = useParams({ strict: false })

  const { data: run, isPending } = useQuery({
    ...orchestrationRunQuery(runId ?? ''),
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 1000 : false),
  })

  return (
    <div>
      <Link
        to="/orchestration-runs"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        orchestration runs
      </Link>

      {isPending ? (
        <Skeleton className="h-96 w-full" />
      ) : !run ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            run not found.
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {run.name}
              <Badge variant={runVariant[run.status]}>{run.status}</Badge>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>step</TableHead>
                  <TableHead>status</TableHead>
                  <TableHead>progress</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {run.steps.map((step) => (
                  <TableRow key={step.name}>
                    <TableCell>{step.name}</TableCell>
                    <TableCell>
                      <Badge variant={stepVariant[step.status]}>{step.status}</Badge>
                    </TableCell>
                    <TableCell>
                      {step.returned}/{step.total}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
