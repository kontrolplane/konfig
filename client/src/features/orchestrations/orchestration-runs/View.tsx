import { memo, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import type { OrchestrationRun, OrchestrationRunStatus } from '@/lib/api/types'
import { orchestrationRunsQuery } from '@/features/orchestrations/queries'
import { PageHeader } from '@/components/PageHeader'
import { FleetFlow } from '@/components/FleetFlow'
import { DateTooltip } from '@/components/DateTooltip'
import { Pagination } from '@/components/Pagination'
import { RunStatusBadge } from '@/components/StatusBadge'
import { subtextClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import { ListBody, ListCard, ListSearch, RowChevron, RowLink, RowName } from '@/components/List'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 5

const STATUSES: OrchestrationRunStatus[] = ['running', 'succeeded', 'failed']

// The status badge is the shared RunStatusBadge: the orchestrations list held a
// verbatim copy of the same map, so a retune of either changed half the
// console's outcomes and left the other half behind.

// Runs are append-only history, like jobs and audit, and both of those paginate.
// api.orchestrations.runs() takes no page parameter, so the slicing is done here
// rather than on the controlplane: the whole history is already in memory, and
// the point of the pager is that a fleet with a year of runs does not render a
// thousand rows into one table.
const LIMIT = 25

// A stable empty history for the first render, so the memoised filter below is
// not recomputed against a fresh `[]` while the query is still pending.
const NO_RUNS: OrchestrationRun[] = []

// How far a run got: the steps that finished clean, over the steps it declares.
//
// It said "<settled>/<total> complete" and counted a failed step and a step the
// engine skipped as complete, so a deploy that died on its second step of five
// read "2/5 complete" - the same sentence a healthy run two steps in gives. On a
// list whose job is to say which run to open, the one thing this cell must not
// do is describe a run that stopped as one making progress. Only `succeeded`
// counts now, and the status column beside it says how the rest ended.
//
// A run with no steps recorded is a sentence rather than "0/0": a run that died
// on its own requisite cycle never got a step, and a ratio of zero over zero
// reads as a clean, instant finish.
function Progress({ run }: { run: OrchestrationRun }) {
  const total = run.steps.length
  if (total === 0) return <span className={subtextClass}>no steps recorded</span>

  const succeeded = run.steps.filter((step) => step.status === 'succeeded').length

  return (
    <span className={cn(subtextClass, 'tabular-nums')}>
      {succeeded}/{total} succeeded
    </span>
  )
}

// One run's row.
//
// memo on the run alone. The history polls every 5s while anything is live,
// and React Query's structural sharing keeps every run that did not change
// under the same object - so only the row whose run actually moved re-renders
// on a tick, rather than all twenty-five with their date tooltips.
const RunRow = memo(function RunRow({ run }: { run: OrchestrationRun }) {
  return (
    <RowLink to="/orchestration-runs/$runId" params={{ runId: run.id }}>
      {/* whitespace-normal, because TableCell defaults to nowrap and
          a run carries the orchestration's name, which is as long as
          the repo made it. Rendered at a 560px container the
          60-character name held the whole table wider than the card:
          the steps ratio was cut to "1/6 succ", and the status and
          started columns were off the card entirely - three of five
          columns reachable only by scrolling the table sideways,
          including the outcome, which is the column this page is
          opened for. Wrapping the name is what makes the table fit,
          and it is the answer the orchestrations list next door
          already renders. break-words rather than break-all per §4: a
          run name is a structured identifier with hyphens to break
          at, so break-words splits nothing that has one, where
          break-all would put this column's min-content at a single
          character and let auto layout collapse it.
          min-w-40 is §4's floor, and the same value the sibling list
          settled on: without it every short name wrapped on the
          desktop render, and a wider floor pushes "5h ago" back off
          the card edge at 560. */}
      <RowName
        to="/orchestration-runs/$runId"
        params={{ runId: run.id }}
        className="min-w-40 whitespace-normal break-words"
      >
        {run.name}
      </RowName>
      {/* No RowFill on this column, and no RowFill in this table at
          all. It was here, and it is the one place §4 says a fill
          must never go: RowFill is `w-full max-w-0` plus a truncating
          block, so the widest column takes its content width and this
          one absorbs whatever is left - and this one holds a fixed
          short ratio while the orchestration name is the unbounded
          value. Rendered at a 560px container the name kept every
          pixel it wanted and the ratio was shaved to `1/6 …`, which
          is data clipped with nothing to recover it from.
          whitespace-nowrap so it cannot be broken instead: it is a
          phrase this page wrote, and it always fits. Moving the fill
          onto the name would mean re-typing `w-full max-w-0` plus a
          truncating block inside RowName's anchor - a hand-rolled
          copy of a primitive, and it would clip the name instead.
          Without a fill the table's auto layout spreads the slack and
          the name, being the widest content, takes most of it; past
          that the table scrolls inside its own overflow-x-auto
          container, so a very long name costs a sideways scroll
          rather than a clipped status. Still reported as a RowName
          that wants a fill variant. */}
      <TableCell className="whitespace-nowrap">
        <Progress run={run} />
      </TableCell>
      <TableCell>
        <RunStatusBadge status={run.status} />
      </TableCell>
      <TableCell className="text-muted-foreground">
        <DateTooltip date={run.created_at} />
      </TableCell>
      <RowChevron />
    </RowLink>
  )
})

// Runs accumulate, and the one being looked for is usually a failure or a named
// orchestration: the same filter pair the agents list uses.
export function View() {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<OrchestrationRunStatus | 'all'>('all')
  const [page, setPage] = useState(0)
  // The whole query result, not its fields: ListBody takes `state` and resolves
  // the five states in the one order that reads correctly. It also reads
  // `isPending` rather than v5's `isLoading` - `isLoading` is
  // `isPending && isFetching`, and React Query pauses a query while the browser
  // is offline, so a paused first load reported "not loading" with no data and
  // this page fell through to "no runs yet": a fleet's whole run history
  // declared empty on the evidence of a request that was never sent.
  const runs = useQuery(orchestrationRunsQuery())

  const all = runs.data ?? NO_RUNS
  const query = search.trim().toLowerCase()
  // A pass over the whole history - a year of runs is thousands of them - so it
  // is redone when the history or a filter changes, not when the page index
  // does: paging through the results used to re-filter everything per click.
  const shown = useMemo(
    () =>
      all.filter(
        (run) =>
          (status === 'all' || run.status === status) &&
          (query === '' || run.name.toLowerCase().includes(query)),
      ),
    [all, status, query],
  )
  const hasFilter = query !== '' || status !== 'all'

  // Clamped for the slice below rather than corrected in an effect. The page
  // index is this component's state and the total is the controlplane's, so a
  // poll that lands while the operator sits on the last page - or a filter
  // applied before the reset below runs - asks for offset 75 of 20 and renders
  // an empty table body under a pager that says "page 2 of 2". Pagination
  // repairs the state itself (it calls onPageChange when the index is past the
  // end), so this only has to keep the paint in between honest.
  const lastPage = Math.max(0, Math.ceil(shown.length / LIMIT) - 1)
  const current = Math.min(page, lastPage)
  const paged = shown.slice(current * LIMIT, (current + 1) * LIMIT)

  // Narrowing while on page 4 would otherwise land on a page past the end of the
  // filtered set, which reads as "no runs" rather than "you are past the end".
  // Done in the two handlers rather than in an effect on [query, status]: that
  // effect ran a second render pass after every keystroke, and deriving state
  // from state is a computation, not a synchronisation with anything outside
  // React (§9).
  function filter(apply: () => void) {
    apply()
    setPage(0)
  }

  return (
    <div>
      <PageHeader
        title="orchestration runs"
        count={all.length}
        description="every execution of an orchestration, newest first."
      />

      <FleetFlow subject="runs" className="mb-6" />

      {/* Drawn while the first read is in flight as well as once there are runs
          to filter. The bar appearing with the data pushed the whole table down
          by its own height exactly as the rows landed, and a layout shift on a
          polling page is a click that lands on the wrong row. It still stays
          away from the first-run and error panels, where a filter over nothing
          is chrome that cannot do anything. */}
      {(runs.isPending || all.length > 0) && (
        <ListSearch
          value={search}
          onChange={(value) => filter(() => setSearch(value))}
          placeholder="search runs"
        >
          <Select
            value={status}
            onValueChange={(v) => filter(() => setStatus(v as OrchestrationRunStatus | 'all'))}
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
              {/* The chevron column carries no meaning of its own, so it stays
                  out of the header row a screen reader announces. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          {/* ListBody is the tbody, and it owns the branch order, the aria-busy
              on the element whose content is being swapped, and the single
              skeleton announcement. The four hand-typed conditions that were
              here are the ones features/list-failure.test.tsx exists to guard.
              `rows` is the post-filter count and not `paged.length`: a page
              index one poll out of date would otherwise render "no runs match
              your search" for a history that is sitting right there. */}
          <ListBody
            state={runs}
            rows={shown.length}
            filtered={hasFilter}
            colSpan={COLUMNS}
            subject="runs"
            empty={{
              icon: History,
              title: 'no runs yet',
              hint: 'runs appear here once an orchestration fires, from the konfig cli or a schedule.',
            }}
          >
            {paged.map((run) => (
              <RunRow key={run.id} run={run} />
            ))}
          </ListBody>
        </Table>
      </ListCard>

      <Pagination page={page} limit={LIMIT} total={shown.length} onPageChange={setPage} />
    </div>
  )
}
