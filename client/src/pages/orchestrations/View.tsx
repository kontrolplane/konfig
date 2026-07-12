import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Workflow, Plus, History } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { orchestrationsQuery } from '@/lib/queries/orchestrations'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const { data: orchestrations, isLoading } = useQuery(orchestrationsQuery())

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">orchestrations</h1>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" asChild>
            <Link to="/orchestration-runs">
              <History />
              runs
            </Link>
          </Button>
          {manager && (
            <Button size="sm" asChild>
              <Link to="/orchestrations/new">
                <Plus />
                create orchestration
              </Link>
            </Button>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>name</TableHead>
              <TableHead>steps</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell colSpan={2} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {!isLoading && (!orchestrations || orchestrations.length === 0) && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={2} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Workflow className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no orchestrations yet</p>
                      <p className="text-sm text-muted-foreground">
                        create an ordered multi-agent workflow to coordinate steps across your
                        fleet.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              orchestrations?.map((o) => (
                <TableRow key={o.id}>
                  <TableCell className="px-4 py-3">
                    <Link
                      to="/orchestrations/$orchestrationId"
                      params={{ orchestrationId: o.id }}
                      className="font-medium hover:underline"
                    >
                      {o.name}
                    </Link>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {o.steps.length}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
