import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, Plus } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { isManager, type Schedule } from '@/lib/api/types'
import { schedulesQuery } from '@/lib/queries/schedules'
import { Badge } from '@/components/ui/badge'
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

// lastRun renders a schedule's last run time, or 'never' if it has not run yet.
function lastRun(schedule: Schedule): string {
  return schedule.last_run_at ? new Date(schedule.last_run_at).toLocaleString() : 'never'
}

export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const { data: schedules, isLoading } = useQuery(schedulesQuery())

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">schedules</h1>
        {manager && (
          <Button size="sm" asChild>
            <Link to="/schedules/new">
              <Plus />
              create schedule
            </Link>
          </Button>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>name</TableHead>
              <TableHead>cron</TableHead>
              <TableHead>kind</TableHead>
              <TableHead>last run</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell colSpan={4} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {!isLoading && (!schedules || schedules.length === 0) && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <CalendarClock className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no schedules yet</p>
                      <p className="text-sm text-muted-foreground">
                        schedule a run or an orchestration on a cron.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              schedules?.map((schedule) => (
                <TableRow key={schedule.id}>
                  <TableCell className="px-4 py-3">
                    <Link
                      to="/schedules/$scheduleId"
                      params={{ scheduleId: schedule.id }}
                      className="font-medium hover:underline"
                    >
                      {schedule.name}
                    </Link>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <code className="text-xs text-muted-foreground">{schedule.cron}</code>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <Badge variant="secondary">{schedule.kind}</Badge>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    <span className="font-mono text-xs">{lastRun(schedule)}</span>
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
