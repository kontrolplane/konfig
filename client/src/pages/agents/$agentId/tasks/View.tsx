import { useState } from 'react'
import { ListChecks } from 'lucide-react'
import type { Task } from '@/lib/api/types'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusBadge } from '@/components/StatusBadge'
import { StateReport } from '@/components/StateReport'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { useAgentTasks } from '../agent'

// A failed task's error outranks its result; either is truncated in the row
// with the full text on hover.
function Outcome({ task }: { task: Task }) {
  const text = task.error || task.result
  if (!text) return <span className="text-muted-foreground">-</span>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={
            task.error ? 'block max-w-md truncate text-destructive' : 'block max-w-md truncate'
          }
        >
          {text}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm whitespace-pre-wrap break-words">{text}</TooltipContent>
    </Tooltip>
  )
}

function Block({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div>
      {children}
    </div>
  )
}

// Full detail for a single task: pretty-printed payload plus the complete
// result / error text, which the row truncates.
function TaskDialog({ task, onClose }: { task: Task | null; onClose: () => void }) {
  return (
    <Dialog open={!!task} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        {task && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <code className="text-sm">{task.task_type}</code>
                <StatusBadge status={task.status} />
              </DialogTitle>
              <DialogDescription>
                <code className="text-xs">{task.id}</code> &middot; created{' '}
                <DateTooltip date={task.created_at} />
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <Block label="payload">
                <pre className="max-h-96 overflow-auto rounded-lg bg-muted/50 p-3 font-mono text-xs">
                  {JSON.stringify(task.payload, null, 2)}
                </pre>
              </Block>
              {task.result && (
                <Block label="result">
                  {task.task_type === 'state' ? (
                    <StateReport text={task.result} className="max-h-96" />
                  ) : (
                    <pre className="max-h-96 overflow-auto rounded-lg bg-muted/50 p-3 font-mono text-xs">
                      {task.result}
                    </pre>
                  )}
                </Block>
              )}
              {task.error && (
                <Block label="error">
                  {task.task_type === 'state' ? (
                    <StateReport text={task.error} tone="failed" className="max-h-96" />
                  ) : (
                    <pre className="max-h-96 overflow-auto rounded-lg bg-destructive/10 p-3 font-mono text-xs text-destructive">
                      {task.error}
                    </pre>
                  )}
                </Block>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function View() {
  const { data: tasks, isLoading } = useAgentTasks()
  const [selected, setSelected] = useState<Task | null>(null)

  return (
    <>
      <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        task history
      </h2>
      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>created</TableHead>
              <TableHead>type</TableHead>
              <TableHead>status</TableHead>
              <TableHead>result</TableHead>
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

            {!isLoading && (tasks ?? []).length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <ListChecks className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no tasks yet</p>
                      <p className="text-sm text-muted-foreground">
                        apply a config to dispatch tasks to this agent.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {(tasks ?? []).map((t) => (
              <TableRow key={t.id} className="cursor-pointer" onClick={() => setSelected(t)}>
                <TableCell className="px-4 py-3 text-muted-foreground">
                  <DateTooltip date={t.created_at} />
                </TableCell>
                <TableCell className="px-4 py-3">
                  <code className="text-xs">{t.task_type}</code>
                </TableCell>
                <TableCell className="px-4 py-3">
                  <StatusBadge status={t.status} />
                </TableCell>
                <TableCell className="px-4 py-3 text-muted-foreground">
                  <Outcome task={t} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <TaskDialog task={selected} onClose={() => setSelected(null)} />
    </>
  )
}
