import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, EyeOff, ListChecks } from 'lucide-react'
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { cn, relativeTime } from '@/lib/utils'
import { isNoopTask, parseConvergeSummary } from '@/lib/converge'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import type { Task } from '@/lib/api/types'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusBadge } from '@/components/StatusBadge'
import { StateReport } from '@/components/StateReport'
import { Button } from '@/components/ui/button'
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

// A failed task's error outranks its result. The row shows the first line (for
// a state run, the "summary:" counts) truncated, with the full text on hover.
function Outcome({ task }: { task: Task }) {
  const text = task.error || task.result
  if (!text) return <span className="text-muted-foreground">-</span>
  const lines = text.split('\n').filter((l) => l.trim() !== '')
  const display = (lines[0] ?? text).replace(/^summary:\s*/i, '')
  // Preview only the first several lines: a state report can be dozens of
  // resources long, and the full text lives in the task detail dialog.
  const preview = lines.slice(0, 10)
  const more = lines.length - preview.length
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={cn('block max-w-md truncate', task.error && 'text-destructive')}
        >
          {display}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm whitespace-pre-wrap break-words">
        {preview.join('\n')}
        {more > 0 && `\n… +${more} more — open the task for the full report`}
      </TooltipContent>
    </Tooltip>
  )
}

function Block({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2.5">
      <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      {children}
    </div>
  )
}

// Full detail for a single task: the complete result / error report (structured
// for a state run), plus the payload, which is collapsed for a state task since
// it carries the whole desired state.
function TaskDetail({ task }: { task: Task }) {
  const body = task.error || task.result
  const failed = Boolean(task.error)
  const isState = task.task_type === 'state'

  return (
    <>
      <DialogHeader className="gap-2">
        <DialogTitle className="flex items-center gap-2">
          <code className="text-sm">{task.task_type}</code>
          <StatusBadge status={task.status} />
        </DialogTitle>
        <DialogDescription>
          <code className="text-xs">{task.id}</code> &middot; created{' '}
          <DateTooltip date={task.created_at} />
        </DialogDescription>
      </DialogHeader>

      {/* Result on the left, the dispatched payload on the right. */}
      <div className="mt-2 grid items-start gap-5 md:grid-cols-2 md:gap-8">
        <Block label={failed ? 'error' : 'result'}>
          {isState && body ? (
            <StateReport text={body} tone={failed ? 'failed' : 'muted'} className="max-h-[28rem]" />
          ) : (
            <pre
              className={cn(
                'max-h-[28rem] overflow-auto rounded-lg border p-4 font-mono text-xs leading-relaxed',
                failed
                  ? 'border-destructive/30 bg-destructive/10 text-destructive'
                  : 'border-border bg-muted/40',
              )}
            >
              {body || 'no result'}
            </pre>
          )}
        </Block>

        <Block label="payload">
          <pre className="max-h-[28rem] overflow-auto rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs leading-relaxed">
            {JSON.stringify(task.payload, null, 2)}
          </pre>
        </Block>
      </div>
    </>
  )
}

function TaskDialog({ task, onClose }: { task: Task | null; onClose: () => void }) {
  return (
    <Dialog open={!!task} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-5xl">{task && <TaskDetail task={task} />}</DialogContent>
    </Dialog>
  )
}

type ConvergePoint = { time: string; unchanged: number; changed: number; failed: number }

// Per-converge resource counts pulled from each state task's report summary line
// ("summary: N changed, M failed, K unchanged", emitted by cmd/agent/state.go).
// Oldest-first and capped so the chart stays legible; command tasks carry no
// summary and are skipped.
function buildConverges(tasks: Task[]): ConvergePoint[] {
  const points: ConvergePoint[] = []
  for (const t of tasks) {
    if (t.task_type !== 'state') continue
    const summary = parseConvergeSummary(t.result || t.error || '')
    if (!summary) continue
    points.push({ time: t.created_at, ...summary })
    if (points.length >= 30) break
  }
  return points.reverse()
}

const convergeConfig = {
  unchanged: { label: 'unchanged', theme: { light: '#16a34a', dark: '#22c55e' } },
  changed: { label: 'changed', theme: { light: '#2563eb', dark: '#3b82f6' } },
  failed: { label: 'failed', color: 'var(--destructive)' },
} satisfies ChartConfig

// A step line per outcome across an agent's recent converges: unchanged (green),
// changed (blue), and failed (red) resource counts over time, on a shared count
// y-axis so the totals read at a glance.
function ConvergeChart({ points }: { points: ConvergePoint[] }) {
  return (
    <div className="mb-6 rounded-xl bg-card p-4 ring-1 ring-foreground/10">
      <h2 className="mb-3 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        converge history
      </h2>
      <ChartContainer config={convergeConfig} className="h-40 w-full">
        <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="time" hide />
          <YAxis width={28} tickLine={false} axisLine={false} allowDecimals={false} />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) => {
                  const t = payload?.[0]?.payload?.time as string | undefined
                  return t ? relativeTime(t) : ''
                }}
              />
            }
          />
          <Line type="step" dataKey="unchanged" stroke="var(--color-unchanged)" strokeWidth={2} dot={false} />
          <Line type="step" dataKey="changed" stroke="var(--color-changed)" strokeWidth={2} dot={false} />
          <Line type="step" dataKey="failed" stroke="var(--color-failed)" strokeWidth={2} dot={false} />
          <ChartLegend content={<ChartLegendContent />} />
        </LineChart>
      </ChartContainer>
    </div>
  )
}

const PAGE_SIZE = 15

export function View() {
  const { data: tasks, isLoading } = useAgentTasks()
  const [selected, setSelected] = useState<Task | null>(null)
  const [page, setPage] = useState(0)
  // A converging agent writes one task per interval whether or not anything
  // needed doing, so the history is mostly no-ops. Hiding them leaves the runs
  // that changed or broke something, which is what the history is read for.
  const [hideNoops, setHideNoops] = useState(false)

  // Memoised so the derived lists below keep a stable identity: `tasks ?? []`
  // would hand them a fresh array on every render while the query is pending.
  const history = useMemo(() => tasks ?? [], [tasks])
  // The chart deliberately stays over every task: the unchanged line is the
  // healthy baseline, and dropping it would make a quiet fleet look idle.
  const converges = useMemo(() => buildConverges(history), [history])

  const noopCount = useMemo(() => history.filter(isNoopTask).length, [history])
  const all = useMemo(
    () => (hideNoops ? history.filter((task) => !isNoopTask(task)) : history),
    [history, hideNoops],
  )

  const pageCount = Math.max(1, Math.ceil(all.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const start = safePage * PAGE_SIZE
  const pageTasks = all.slice(start, start + PAGE_SIZE)

  // The history is not empty, the filter emptied it.
  const allHidden = hideNoops && history.length > 0 && all.length === 0

  return (
    <>
      {converges.length >= 2 && <ConvergeChart points={converges} />}
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
          task history
          {all.length > 0 && <span className="text-muted-foreground/60">{all.length}</span>}
        </h2>
        {/* Only offered once there is something to hide. */}
        {noopCount > 0 && (
          <Button
            variant={hideNoops ? 'secondary' : 'ghost'}
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => {
              setHideNoops((on) => !on)
              // The page index means something different against a shorter list.
              setPage(0)
            }}
            title={
              hideNoops
                ? 'show converges that changed nothing'
                : 'hide converges that changed nothing and failed nothing'
            }
          >
            <EyeOff className="size-3.5" />
            hide no-ops
            <span className="tabular-nums text-muted-foreground">{noopCount}</span>
          </Button>
        )}
      </div>
      <div className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead className="px-4">created</TableHead>
              <TableHead className="px-4">type</TableHead>
              <TableHead className="px-4">status</TableHead>
              <TableHead className="px-4">result</TableHead>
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

            {!isLoading && all.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="whitespace-normal px-4 py-12">
                  <div className="mx-auto flex max-w-md flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      {allHidden ? (
                        <EyeOff className="size-5" />
                      ) : (
                        <ListChecks className="size-5" />
                      )}
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">
                        {allHidden ? 'nothing but no-op converges' : 'no tasks yet'}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {allHidden
                          ? `all ${history.length} tasks in this agent's history converged with nothing to change.`
                          : 'tasks appear here when this agent converges or runs a command.'}
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {pageTasks.map((t) => (
              <TableRow key={t.id} className="cursor-pointer" onClick={() => setSelected(t)}>
                <TableCell className="px-4 py-3.5 text-muted-foreground">
                  <DateTooltip date={t.created_at} />
                </TableCell>
                <TableCell className="px-4 py-3.5">
                  <code className="text-xs">{t.task_type}</code>
                </TableCell>
                <TableCell className="px-4 py-3.5">
                  <StatusBadge status={t.status} />
                </TableCell>
                <TableCell className="px-4 py-3.5 text-muted-foreground">
                  <Outcome task={t} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {all.length > PAGE_SIZE && (
        <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
          <span className="tabular-nums">
            {start + 1}–{Math.min(all.length, start + PAGE_SIZE)} of {all.length}
          </span>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={safePage === 0}
              onClick={() => setPage(safePage - 1)}
            >
              <ChevronLeft className="size-4" />
              prev
            </Button>
            <span className="tabular-nums">
              page {safePage + 1} / {pageCount}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={safePage >= pageCount - 1}
              onClick={() => setPage(safePage + 1)}
            >
              next
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}

      <TaskDialog task={selected} onClose={() => setSelected(null)} />
    </>
  )
}
