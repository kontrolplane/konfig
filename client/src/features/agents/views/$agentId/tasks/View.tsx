import { useMemo, useState, type MouseEvent } from 'react'
import { AlertTriangle, EyeOff, ListChecks } from 'lucide-react'
import { cn, relativeTime } from '@/lib/utils'
import { isNoopTask, parseConvergeSummary, taskOutcome } from '@/features/agents/converge'
import { ConvergeTimeline, type ConvergeMark } from '@/components/ConvergeTimeline'
import type { Task } from '@/lib/api/types'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { ListCard, ListEmpty, ListLoading } from '@/components/List'
import { Pagination } from '@/components/Pagination'
import { PayloadView } from '@/components/PayloadView'
import { StatusBadge } from '@/components/StatusBadge'
import { StateReport } from '@/features/agents/components/StateReport'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { labelClass } from '@/components/typography'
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
//
// A converge that changed nothing is the exception: "0 changed, 0 failed, 12
// unchanged" spends three numbers, two of them zero, to say one word. It reads as
// that word instead, so a scan down the column lands on the runs that did
// something. The counts are still a hover away, and still in the report.
// The cell shows the failure when there is one, since that is what a scan down
// the column is looking for, and the report otherwise. The hover carries the
// report rather than the headline the row already shows, because repeating one
// line in a tooltip is worse than no tooltip, and it previews only the first
// several lines: a state report can be dozens of resources long, and the full
// text lives in the task detail dialog.
function Outcome({ task }: { task: Task }) {
  const { body, headline } = taskOutcome(task)
  const text = headline || body
  if (!text) return <span className="text-muted-foreground">-</span>
  const display = isNoopTask(task)
    ? 'unchanged'
    : (text.split('\n').find((l) => l.trim() !== '') ?? text).replace(/^summary:\s*/i, '')
  const lines = body.split('\n').filter((l) => l.trim() !== '')
  const preview = lines.slice(0, 10)
  const more = lines.length - preview.length
  // HintTooltip rather than a `tabIndex={0}` span: a focusable span has no role,
  // so a screen reader announced the truncated line and nothing about it, and it
  // added a tab stop per row inside a row that is itself clickable. Its button
  // is also what List.tsx's row-click guard already skips, so opening the report
  // stays the job of the type cell's own control.
  return (
    <HintTooltip
      underline={false}
      className={cn('block max-w-md truncate', task.error && 'text-destructive')}
      hint={
        <span className="block max-w-sm whitespace-pre-wrap break-words">
          {preview.join('\n')}
          {more > 0 && `\n… +${more} more; open the task for the full report`}
        </span>
      }
    >
      {display}
    </HintTooltip>
  )
}

// h3 because the dialog's own title is the h2 above it, so the two column
// labels nest under it rather than skipping a level.
function Block({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2.5">
      <h3 className={labelClass}>{label}</h3>
      {children}
    </div>
  )
}

// Full detail for a single task: the complete result / error report (structured
// for a state run), plus the payload the task was dispatched with, laid out as
// the state document or the arguments it is rather than as raw JSON.
function TaskDetail({ task }: { task: Task }) {
  const { body, headline } = taskOutcome(task)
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
          <code className="text-ui">{task.id}</code> &middot; created{' '}
          <DateTooltip date={task.created_at} />
        </DialogDescription>
      </DialogHeader>

      {/* Result on the left, the dispatched payload on the right. */}
      <div className="mt-2 grid items-start gap-5 md:grid-cols-2 md:gap-8">
        {/* "error" would be the wrong name for a box that is mostly a report of
            what each of 34 resources did, one of which failed. */}
        <Block label={headline ? 'report' : failed ? 'error' : 'result'}>
          {isState && body ? (
            <StateReport
              text={body}
              headline={headline}
              tone={failed ? 'failed' : 'muted'}
              className="max-h-[28rem]"
            />
          ) : (
            <pre
              className={cn(
                'max-h-[28rem] overflow-auto rounded-lg border p-4 font-mono text-ui leading-relaxed',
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
          <PayloadView payload={task.payload} className="max-h-[28rem]" />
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

// Per-converge resource counts pulled from each state task's report summary line
// ("summary: N changed, M failed, K unchanged", emitted by cmd/agent/state.go).
// Oldest-first and capped so the timeline stays legible; command tasks carry no
// summary and are skipped.
//
// A skipped resource is a consequence of a failure, and the failure is already
// the mark's outcome, so skipped rides along in the read-out rather than
// becoming a fourth kind of mark.
function buildConverges(tasks: Task[], agent: string): ConvergeMark[] {
  const marks: ConvergeMark[] = []
  for (const t of tasks) {
    if (t.task_type !== 'state') continue
    const summary = parseConvergeSummary(t.result || t.error || '')
    if (!summary) continue
    marks.push({
      id: t.id,
      agent,
      time: t.created_at,
      unchanged: summary.unchanged,
      changed: summary.changed,
      failed: summary.failed,
      skipped: summary.skipped,
    })
    if (marks.length >= 30) break
  }
  return marks.reverse()
}

// One agent's converges on a real time axis. The single lane is the same
// component the dashboard lays the whole fleet out in, so the two read as one
// view of the same thing at two zoom levels - and the gaps between marks say
// how regularly this host is actually reporting, which the count-per-converge
// line chart this replaces could not show at all.
function ConvergeChart({ marks }: { marks: ConvergeMark[] }) {
  return (
    <Card className="mb-6 p-4">
      <h2 className={cn(labelClass, 'mb-3')}>converge activity</h2>
      <ConvergeTimeline marks={marks} showLaneLabels={false} />
    </Card>
  )
}

const PAGE_SIZE = 15

// View is one agent's task history.
//
// A converging agent writes one task per interval whether or not anything needed
// doing, so the history is mostly unchanged runs. Hiding them leaves the runs
// that changed or broke something, which is what the history is read for, so
// that is the default and the toggle says how many it is holding back - and
// when the filter empties the list, the page says so rather than claiming the
// history is empty. Changing the filter resets the page index, which means
// something different against a shorter list.
//
// The task list is memoised so the derived lists keep a stable identity; `tasks
// ?? []` would hand them a fresh array on every render while the query is
// pending. The endpoint serves the newest page of an append-only history, and a
// host converging for a month has far more behind it, so a view showing 500 rows
// as though they were all of them would be lying by omission. The timeline
// deliberately stays over every task rather than the filtered rows, because an
// unchanged converge is the healthy baseline and dropping those marks would make
// a quiet fleet look idle - and would hide the reporting gaps. The poll keeps
// the last good history on screen through a blip, so only a failure with nothing
// cached is reported as one: otherwise a stale-but-real history would be
// replaced by an error the operator can do nothing with.
export function View() {
  const { data: tasks, isLoading, isError } = useAgentTasks()
  const [selected, setSelected] = useState<Task | null>(null)
  const [page, setPage] = useState(0)
  const [hideUnchanged, setHideUnchanged] = useState(true)

  const history = useMemo(() => tasks?.items ?? [], [tasks])
  const truncated = (tasks?.total ?? 0) > history.length
  const converges = useMemo(() => buildConverges(history, 'this agent'), [history])

  const unchangedCount = useMemo(() => history.filter(isNoopTask).length, [history])
  const all = useMemo(
    () => (hideUnchanged ? history.filter((task) => !isNoopTask(task)) : history),
    [history, hideUnchanged],
  )

  const pageCount = Math.max(1, Math.ceil(all.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const start = safePage * PAGE_SIZE
  const pageTasks = all.slice(start, start + PAGE_SIZE)

  const allHidden = hideUnchanged && history.length > 0 && all.length === 0
  const loadFailed = isError && history.length === 0

  // The type cell holds the real control, the same split RowLink makes in
  // components/List.tsx: the keyboard and screen-reader path is that button, and
  // the row click stays a mouse convenience. A click that landed on a control of
  // its own is left to it rather than being opened twice.
  function openTask(event: MouseEvent<HTMLTableRowElement>, task: Task) {
    if (event.target instanceof HTMLElement && event.target.closest('a,button')) return
    setSelected(task)
  }

  return (
    <>
      {converges.length > 0 && <ConvergeChart marks={converges} />}
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className={cn(labelClass, 'flex items-center gap-2')}>
          task history
          {all.length > 0 && (
            <span className="tabular-nums text-muted-foreground/60">{all.length}</span>
          )}
        </h2>
        {/* Only offered once there is something to hide. */}
        {unchangedCount > 0 && (
          // The explanation goes through the console's own Tooltip rather than a
          // native `title`, which is mouse-only, cannot be styled, and is the
          // one hint on the page that ignores the disable-tooltips preference.
          // The size overrides are gone with it: `sm` already is h-7/px-2.5, so
          // re-specifying every dimension the variant owns meant a change to the
          // scale would stop here.
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={hideUnchanged ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={hideUnchanged}
                onClick={() => {
                  setHideUnchanged((on) => !on)
                  setPage(0)
                }}
              >
                <EyeOff aria-hidden />
                hide unchanged
                <span className="tabular-nums text-muted-foreground">{unchangedCount}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {hideUnchanged
                ? 'show the converges that changed nothing'
                : 'hide the converges that changed nothing and failed nothing'}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {/* ListCard, not a hand-written `rounded-xl bg-card ring-1
          ring-foreground/10`: that is the same surface spelled out again, and
          spelling it out is how a table stops matching the cards beside it. */}
      <ListCard className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>created</TableHead>
              <TableHead>type</TableHead>
              <TableHead>status</TableHead>
              <TableHead>result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* The shared list states. All three were hand-rolled copies of
                these blocks; the two richer messages this tab does need - a
                filter that hid everything, and a history that is genuinely
                empty - are ListEmpty's own props, and the failed fetch is the
                same block with `tone="error"` so it cannot be mistaken for the
                empty history it is the opposite of. */}
            {isLoading && <ListLoading colSpan={4} />}

            {!isLoading && loadFailed && (
              <ListEmpty
                colSpan={4}
                tone="error"
                icon={AlertTriangle}
                title="could not load task history"
                hint="the request for this agent's tasks failed. it keeps retrying every few seconds, so the history appears as soon as the control plane answers."
              />
            )}

            {!isLoading && !loadFailed && all.length === 0 && (
              <ListEmpty
                colSpan={4}
                icon={allHidden ? EyeOff : ListChecks}
                title={allHidden ? 'every run here was unchanged' : 'no tasks yet'}
                hint={
                  allHidden
                    ? `all ${history.length} tasks in this agent's history converged with nothing to change. turn off "hide unchanged" to see them.`
                    : 'tasks appear here when this agent converges or runs a command.'
                }
              />
            )}

            {pageTasks.map((t) => (
              <TableRow
                key={t.id}
                className="cursor-pointer"
                onClick={(event) => openTask(event, t)}
              >
                <TableCell className="py-2.5 tabular-nums text-muted-foreground">
                  <DateTooltip date={t.created_at} />
                </TableCell>
                <TableCell className="py-2.5">
                  <button
                    type="button"
                    onClick={() => setSelected(t)}
                    aria-label={`open ${t.task_type} task from ${relativeTime(t.created_at)}`}
                    className="focus-ring rounded-sm underline-offset-4 hover:underline"
                  >
                    <code className="text-ui">{t.task_type}</code>
                  </button>
                </TableCell>
                <TableCell className="py-2.5">
                  <StatusBadge status={t.status} />
                </TableCell>
                <TableCell className="py-2.5 text-muted-foreground">
                  <Outcome task={t} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ListCard>

      {/* The shared pager, so this history reads and behaves like every other
          paged list and its prev/next carry accessible names. */}
      <Pagination page={safePage} limit={PAGE_SIZE} total={all.length} onPageChange={setPage} />

      {/* What the server held back. Without this the oldest row on the last page
          reads as the beginning of the host's history rather than as the edge of
          one page of it. */}
      {truncated && (
        <p className="mt-2 text-ui text-muted-foreground">
          showing the newest {history.length} of {tasks?.total} tasks recorded for this agent
        </p>
      )}

      <TaskDialog task={selected} onClose={() => setSelected(null)} />
    </>
  )
}
