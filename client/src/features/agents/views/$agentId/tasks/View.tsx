import { memo, useCallback, useMemo, useState, type MouseEvent } from 'react'
import { AlertTriangle, Copy, EyeOff, ListChecks } from 'lucide-react'
import { cn, copyToClipboard, relativeTime } from '@/lib/utils'
import { isNoopTask, parseConvergeSummary, taskOutcome } from '@/features/agents/converge'
import { ConvergeTimeline, type ConvergeMark } from '@/components/ConvergeTimeline'
import type { Task } from '@/lib/api/types'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { ListCard, ListEmpty, ListLoading, ROW_CONTROLS } from '@/components/List'
import { Pagination } from '@/components/Pagination'
import { PayloadView } from '@/components/PayloadView'
import { StatusBadge } from '@/components/StatusBadge'
import { StateReport } from '@/features/agents/components/StateReport'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { labelClass, subtextClass } from '@/components/typography'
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

// The two panes of the task dialog and the report inside the left one are one
// reading surface, so their scroll height is one number: three `max-h-[28rem]`
// literals could drift apart and leave the dialog's columns ending at different
// heights, and an arbitrary value has no place on the spacing scale either way.
// The same step the events feed's dialog uses (features/events/views/View.tsx).
const PANE_HEIGHT = 'max-h-112'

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
  // A dash said two different things at once: a task the agent has not reported
  // on yet, and a task that reported nothing at all. On a tab that polls every
  // five seconds the first is the common one, and it is not a missing result -
  // it is a result that has not happened. Each says which it is, in a word
  // rather than in a punctuation mark that reads out as nothing.
  if (!text) {
    const inFlight = task.status === 'pending' || task.status === 'running'
    return <span className="text-muted-foreground">{inFlight ? 'no report yet' : 'no output'}</span>
  }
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
      // `block w-full truncate`, and the cell it sits in is the table's fill
      // column (`w-full max-w-0`, below). The cap used to be `max-w-md` here
      // and it was wrong at both ends in a render. On a laptop the line stopped
      // ~220px short of the card's right edge, ellipsis sitting in the middle
      // of empty table, because a fixed 28rem is not the width the column has.
      // At a 560px container it was worse than short: the fixed cap made the
      // table's minimum wider than the card, ListCard's overflow-hidden cut the
      // outcome off mid-word with no ellipsis, and "0 skipped, 31 unchanged"
      // ended as "31 unc" - a truncation that reads as the agent's own text.
      //
      // `w-full` rather than `block` alone is the half no class chain shows:
      // HintTooltip renders a real <button>, a button's shrink-to-fit width
      // makes its min-content equal its max-content, so an auto-width button
      // re-inflated the column straight past the cell's max-w-0. Proved at
      // 500px, where `block truncate` still ran the line off the card while the
      // same markup with a <div> truncated properly. A definite width is what
      // lets `truncate` resolve against the column instead of against the text.
      className={cn('block w-full truncate', task.error && 'text-destructive')}
      hint={
        // data-verbatim because index.css lowercases tooltip content - it is
        // chrome, and chrome is our copy - while this panel holds the agent's
        // own words: a resource id, a unit name, a package manager's error.
        // "Unit nginx.service not found" arriving as "unit nginx.service not
        // found" is the console quietly editing the evidence.
        <span data-verbatim className="block max-w-sm whitespace-pre-wrap break-words">
          {preview.join('\n')}
          {more > 0 && `\n… +${more} more; open the task for the full report`}
        </span>
      }
    >
      {/* The same reason on the trigger: HintTooltip renders a real <button>,
          and index.css lowercases buttons. */}
      <span data-verbatim>{display}</span>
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
//
// Exported for the same reason AgentDryRunDialog exports DryRunNotice: the body
// of this dialog is inside a Radix portal, which needs a client mount, so a
// server render of the tab draws the trigger rows and nothing of the panel that
// holds the longest strings in the product. The two panes here are exactly what
// a layout render has to look at, and this is the only way to put them on the
// page - the portal is why they were never once seen at a width.
export function TaskDetail({ task }: { task: Task }) {
  const { body, headline } = taskOutcome(task)
  const failed = Boolean(task.error)
  const isState = task.task_type === 'state'
  const inFlight = task.status === 'pending' || task.status === 'running'

  // A task carrying nothing in either field read as "no result" at every
  // status, and the four statuses are not one fact. Two of them are in-flight
  // states of the data rather than of the request: this tab polls every five
  // seconds precisely so a just-dispatched apply can be watched moving through
  // them, so the dialog is opened on a task that has not answered yet far more
  // often than on one that answered with nothing.
  const missing =
    task.status === 'pending'
      ? 'dispatched. no agent has picked this task up yet, so there is nothing to report.'
      : task.status === 'running'
        ? 'the agent is running this task. its report appears here when it finishes.'
        : 'this task finished without sending a result or an error.'

  // One announcement for the whole dialog, the shape TestReport.tsx uses: the
  // poll swaps this panel under the reader when the task lands, and without a
  // live region a screen reader is left on "the agent is running this task"
  // with no way to learn that it finished. One node for the surface rather than
  // one per pane, because two live regions in one dialog interrupt each other.
  const phase = inFlight ? missing : failed ? 'this task failed.' : 'this task completed.'

  return (
    <>
      <DialogHeader className="gap-2">
        <DialogTitle className="flex items-center gap-2">
          <code className="text-sm">{task.task_type}</code>
          <StatusBadge status={task.status} />
        </DialogTitle>
        <DialogDescription>
          {/* The task id is what `konfig` and the controlplane's logs are
              searched by, so it copies in one click - the same control the
              agent header puts on the agent id. break-words because a dialog
              at 360px is narrower than a uuid set in mono. */}
          <button
            type="button"
            onClick={() => copyToClipboard(task.id, 'task id copied')}
            className="focus-ring inline-flex max-w-full items-center gap-1.5 rounded-sm align-middle hover:text-foreground"
          >
            <code className="min-w-0 break-words text-ui">{task.id}</code>
            <Copy aria-hidden className="size-3 shrink-0" />
            <span className="sr-only">copy task id</span>
          </button>{' '}
          &middot; created <DateTooltip date={task.created_at} />
        </DialogDescription>
      </DialogHeader>

      <p role="status" className="sr-only">
        {phase}
      </p>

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
              className={PANE_HEIGHT}
            />
          ) : body ? (
            <pre
              className={cn(
                PANE_HEIGHT,
                // A command's stdout is of unbounded width as well as length: a
                // rendered template line, a base64 blob, a stack trace. `pre`
                // alone pins every line to one row and leaves the pane scrolling
                // sideways to read an error message, so the whitespace is kept
                // but the wrapping is allowed. `break-words` rather than
                // `break-all`: break-all also breaks ordinary words mid-word, so
                // a sentence of prose from a package manager came out hyphen-less
                // and unreadable, while break-words only splits a token that
                // cannot fit on a line of its own - which is the hash and the url
                // it is there for. The overflow stays for the one thing wrapping
                // cannot fix, a line of aligned columns.
                'overflow-auto whitespace-pre-wrap break-words rounded-lg border p-4 font-mono text-ui leading-relaxed',
                failed
                  ? 'border-destructive/30 bg-destructive/10 text-destructive'
                  : 'border-border bg-muted/40',
              )}
            >
              {body}
            </pre>
          ) : (
            // Our sentence about the task, not the task's own output, so it is a
            // <p> in the body face rather than a mono box pretending to hold a
            // report that does not exist.
            <p className={cn(subtextClass, 'rounded-lg border border-border bg-muted/40 p-4')}>
              {missing}
            </p>
          )}
        </Block>

        <Block label="payload">
          <PayloadView payload={task.payload} className={PANE_HEIGHT} />
        </Block>
      </div>
    </>
  )
}

// Memoised, with a stable `onClose` from the view. The dialog body holds the
// heaviest render on the tab - a state report parsed line by line and a payload
// view that may syntax-highlight a whole document - and it sat under a view
// that re-renders for reasons that are not this task: a history poll that
// moved some other row, a page turn, the hide-unchanged toggle. Structural
// sharing keeps `task` the same object while it is unchanged, so this now
// renders when the open task itself moves and not otherwise.
const TaskDialog = memo(function TaskDialog({
  task,
  onClose,
}: {
  task: Task | null
  onClose: () => void
}) {
  return (
    <Dialog open={!!task} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-5xl">{task && <TaskDetail task={task} />}</DialogContent>
    </Dialog>
  )
})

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
//
// The query's first load and its failure are handed down rather than branched
// on out here, which is what the panel's own isPending/isError are for: it draws
// bare rails and a live axis in every non-data state, so the card is the same
// height and the same shape throughout. The rejected alternative was the guard
// this used to have - render the card only once a converge had been parsed -
// and it had both halves of §1 wrong at once. The panel appeared when the first
// poll landed and pushed the entire table down by its height, on the one tab in
// the console that polls every five seconds; and "the controlplane did not
// answer" and "this host has never converged" were the same absent card.
function ConvergeChart({
  marks,
  isPending,
  isError,
}: {
  marks: ConvergeMark[]
  isPending: boolean
  isError: boolean
}) {
  return (
    <Card className="mb-6 p-4">
      <h2 className={cn(labelClass, 'mb-3')}>converge activity</h2>
      <ConvergeTimeline
        marks={marks}
        showLaneLabels={false}
        isPending={isPending}
        isError={isError}
        emptyMessage="no converges recorded for this host yet"
      />
    </Card>
  )
}

// One row of the history, memoised on the task object. The tab polls every
// five seconds and structural sharing hands back the same object for every task
// that did not move, so a poll that lands one new converge renders one row
// rather than the page - and opening or closing the dialog, which is state on
// the view, renders none. Each row is not cheap: Outcome splits and scans the
// task's whole report for its headline and tooltip preview, and carries a
// tooltip and a status badge besides. `onOpen` is the view's state setter,
// which React keeps stable, so it does not defeat the memo.
const TaskRow = memo(function TaskRow({
  task,
  onOpen,
}: {
  task: Task
  onOpen: (task: Task) => void
}) {
  // The type cell holds the real control, the same split RowLink makes in
  // components/List.tsx: the keyboard and screen-reader path is that button, and
  // the row click stays a mouse convenience. A click that landed on a control of
  // its own is left to it rather than being opened twice.
  function openTask(event: MouseEvent<HTMLTableRowElement>) {
    // ROW_CONTROLS rather than a hand-typed 'a,button', which is the same guard
    // written shorter and sixteen selectors worse. Radix portals this dialog to
    // document.body, but React events still bubble along the React tree, so a
    // click anywhere inside the open dialog arrived here and re-selected the
    // task behind it; [role="dialog"] is in the shared list for that exact
    // reason, and so are the controls a cell could hold later.
    if (event.target instanceof HTMLElement && event.target.closest(ROW_CONTROLS)) return
    onOpen(task)
  }

  return (
    <TableRow className="cursor-pointer" onClick={openTask}>
      <TableCell className="py-2.5 tabular-nums text-muted-foreground">
        <DateTooltip date={task.created_at} />
      </TableCell>
      <TableCell className="py-2.5">
        <button
          type="button"
          onClick={() => onOpen(task)}
          // The row opens a dialog rather than expanding in place, so
          // the control says so. aria-expanded/aria-controls would
          // describe a disclosure this is not, and would name an id
          // that only exists while the dialog is mounted.
          aria-haspopup="dialog"
          aria-label={`open ${task.task_type} task from ${relativeTime(task.created_at)}`}
          className="focus-ring rounded-sm underline-offset-4 hover:underline"
        >
          <code className="text-ui">{task.task_type}</code>
        </button>
      </TableCell>
      <TableCell className="py-2.5">
        <StatusBadge status={task.status} />
      </TableCell>
      {/* `w-full max-w-0` is RowFill's geometry (components/List.tsx),
          spelled out here because this cell's child is the Outcome
          button rather than RowFill's own div. It is the one column
          that should absorb the table's spare width - the other
          three hold a timestamp, a task type and a status word, all
          of fixed length - and a max-content width of zero is what
          stops an unbounded outcome line from deciding the table's
          minimum width. Without it the result column was 28rem at
          every container width: short of the card on a laptop, and
          wider than the card at 560px, where it pushed the table
          past ListCard's overflow-hidden and the line was cut with
          no ellipsis. */}
      <TableCell className="w-full max-w-0 py-2.5 text-muted-foreground">
        <Outcome task={task} />
      </TableCell>
    </TableRow>
  )
})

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
  // isPending, not v5's isLoading. The two agree on a plain first load, which
  // is why the difference went unnoticed: isLoading is `isPending &&
  // isFetching`, so it is false while a query is *paused* rather than in
  // flight - and React Query pauses every query while the browser reports
  // itself offline. The branch below then reached "no tasks yet" for a history
  // it had never managed to ask for, which is the §1 collapse this tab can
  // least afford: the answer to "what has this host been doing" was that it
  // had done nothing.
  const { data: tasks, isPending, isError } = useAgentTasks()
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

  // The dialog reads its task out of the current history on every poll rather
  // than holding the object that was clicked. The snapshot meant a dialog
  // opened on a running task stayed running for as long as it was open - the
  // status badge, the report pane and the payload all frozen at the instant of
  // the click - while the row behind it went green. A five-second poll exists
  // to show exactly that transition, and the surface showing it was the one
  // place it could not be seen. The clicked object stays as the fallback, so a
  // task no longer on the served page cannot blank the dialog out from under
  // whoever is reading it.
  const active = selected ? (history.find((task) => task.id === selected.id) ?? selected) : null

  // Stable, so the memoised dialog is not re-rendered by a fresh closure.
  const closeTask = useCallback(() => setSelected(null), [])

  return (
    <>
      <ConvergeChart marks={converges} isPending={isPending} isError={loadFailed} />

      {/* A failed poll over a history that is already on screen is not the
          error state: those rows are real, and they are still the best thing
          known about this host, so they stay and the failure is said quietly
          beside them. Deliberately not a live region (§2) - it reappears on
          every failed poll, and a region interrupting the reader every five
          seconds is worse than the staleness it is reporting. */}
      {isError && history.length > 0 && (
        <p className={cn(subtextClass, 'mb-3 flex items-start gap-1.5')}>
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning" />
          the last refresh failed. these rows are this agent's history as of the last request that
          answered.
        </p>
      )}

      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className={cn(labelClass, 'flex items-center gap-2')}>
          task history
          {all.length > 0 && (
            // Full muted foreground rather than /60, which put a count at
            // 2xs under 3:1 in the light theme; the state tab's section
            // counts make the same correction.
            <span className="tabular-nums text-muted-foreground">{all.length}</span>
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
          {/* aria-busy on the element whose content is being swapped, which is
              this one: §2, and the same place ListBody puts it. */}
          <TableBody aria-busy={isPending}>
            {/* The shared list states. All three were hand-rolled copies of
                these blocks; the two richer messages this tab does need - a
                filter that hid everything, and a history that is genuinely
                empty - are ListEmpty's own props, and the failed fetch is the
                same block with `tone="error"` so it cannot be mistaken for the
                empty history it is the opposite of.

                One exclusive chain rather than four sibling conditions each
                re-stating the ones above it (`!isLoading && !loadFailed && …`),
                because §1's order is the whole contract here and a chain is the
                order. The conditions were right; they were right in four places
                that had to be kept in step by hand, and the rows fell out of
                the chain entirely - they rendered on their own terms and
                happened to be empty in the three states above.

                ListBody would carry all of this, and it was the first thing
                tried. It cannot: its no-matches row is "no tasks match your
                search" for a filter that is not a search, and its single
                `empty` panel cannot be both "no tasks yet" and "every run here
                was unchanged" - the two readings this tab most needs to keep
                apart. */}
            {isPending ? (
              // The label names what is on its way, so the one announcement for
              // the surface is "loading tasks" rather than "loading the list".
              <ListLoading colSpan={4} label="tasks" />
            ) : loadFailed ? (
              <ListEmpty
                colSpan={4}
                tone="error"
                icon={AlertTriangle}
                title="could not load task history"
                hint="the request for this agent's tasks failed. it keeps retrying every few seconds, so the history appears as soon as the controlplane answers."
              />
            ) : all.length === 0 ? (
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
            ) : (
              pageTasks.map((t) => <TaskRow key={t.id} task={t} onOpen={setSelected} />)
            )}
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
        <p className={cn(subtextClass, 'mt-2')}>
          showing the newest {history.length} of {tasks?.total} tasks recorded for this agent
        </p>
      )}

      <TaskDialog task={active} onClose={closeTask} />
    </>
  )
}
