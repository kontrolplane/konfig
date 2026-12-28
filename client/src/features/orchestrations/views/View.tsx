import { memo, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Workflow } from 'lucide-react'
import type { Orchestration, OrchestrationRun } from '@/lib/api/types'
import { orchestrationRunsQuery, orchestrationsQuery } from '@/features/orchestrations/queries'
import { subtextClass } from '@/components/typography'
import { DateTooltip } from '@/components/DateTooltip'
import { RunStatusBadge } from '@/components/StatusBadge'
import { ListBody, ListCard, ListSearch, RowChevron, RowLink, RowName } from '@/components/List'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 5

// A stable empty list for the first render, so `shown` below is not
// recomputed against a fresh `[]` while the query is still pending.
const NO_ORCHESTRATIONS: Orchestration[] = []

// The run outcome goes through the shared RunStatusBadge: this page and the
// runs list each carried a verbatim copy of the same status-to-variant map, so
// retuning one changed half the console's outcomes and left the other half
// behind.

// The step order as the chain it is, rather than as one run-on string. Each name
// is its own chip, so where one step ends and the next begins survives however
// wide the cell turns out to be.
function StepFlow({ orchestration }: { orchestration: Orchestration }) {
  const names = orchestration.steps.map((s) => s.name)
  // In words rather than the em dash this column used to share with "last run".
  // An orchestration that declares no steps is a workflow that cannot do
  // anything, which is worth a sentence; a dash in a cell is the reading an
  // operator gives a value the page simply does not hold.
  if (names.length === 0) return <span className={subtextClass}>no steps declared</span>

  return (
    // An ordered list, because the order *is* the content of this cell: an
    // operator who reads "restart the web tier" before "migrate the database"
    // has read the run backwards. It was a flat row of spans, so the sequence
    // was carried by reading direction and the arrow glyphs alone - nothing a
    // screen reader could report as a first, second and third step.
    //
    // role="list" is not redundant: Tailwind's preflight sets `list-style: none`
    // on every ol, and Safari drops list semantics from a list styled that way.
    // Flow.tsx carries the same explicit role for the same reason.
    //
    // The native `title` that used to carry the untruncated chain is gone. It is
    // unreachable by keyboard and bypasses the disable-tooltips preference
    // ui/tooltip.tsx implements for every other hint in the app (StatusBadge
    // spells this out). HintTooltip was the obvious replacement and is worse
    // here: its `hint` is also rendered sr-only, so a screen reader would hear
    // the whole chain twice - once from this list, once from the hint - and it
    // adds a second tab stop per row, which is what RowLink exists to avoid.
    // Every step name is in the markup either way, so there is no hint to fall
    // back on - which is why nothing here truncates. `flex-wrap`, not a single
    // line of shrinking chips: this was `flex min-w-0` with `min-w-0 truncate`
    // on every chip, and a six-step chain rendered in the desktop render as
    // "drain… -> migr… -> resta… -> warm… -> veri… -> rest…". Six flex siblings
    // that may each shrink to zero share the cell out evenly, so the longest
    // chain - the one an operator most needs to read - is the one cut to four
    // characters, with no tooltip and no full copy anywhere on the page. Wrapped
    // instead, the chain takes a second line on the widest row and every name is
    // whole.
    <ol role="list" className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {names.map((name, i) => (
        <li key={name} className="flex min-w-0 items-center gap-1.5">
          {/* The connector is drawn between two steps that the list already
              reports as consecutive, so reading it out would announce
              "migrate-db right-arrow restart-web". */}
          {i > 0 && (
            <span aria-hidden className="shrink-0 text-muted-foreground/50">
              &rarr;
            </span>
          )}
          {/* break-words, not break-all: a step name is a structured identifier,
              so its min-content has to stay the longest word or the column this
              cell fills claims no width at all. */}
          <code className="break-words rounded bg-muted/60 px-1.5 py-0.5 text-2xs">{name}</code>
        </li>
      ))}
    </ol>
  )
}

// The last outcome, and the three other things this cell can mean.
//
// It used to be one ternary: a run, or an em dash. That collapsed three facts
// into the dash. A runs query still in flight, a runs query that failed, and an
// orchestration that has genuinely never run all rendered the same blank - so a
// controlplane that could not answer for the run history read as a workflow
// nobody has ever triggered, which is a real state and the one worth acting on.
// The steps and the name in the same row come from a *different* query, so this
// column being the only failed one is the normal case rather than an edge.
function LastRun({
  run,
  pending,
  failed,
}: {
  run: OrchestrationRun | undefined
  pending: boolean
  failed: boolean
}) {
  // ui/skeleton is aria-hidden by default; the announcement for the surface is
  // the one ListBody puts on the tbody, and a per-row status line would be one
  // live region per visible orchestration.
  if (pending) return <Skeleton className="h-5 w-28" />

  if (failed) return <span className={subtextClass}>run history unavailable</span>

  // "never run" in words, not a glyph. An em dash is what this console uses for
  // a value it does not hold, and a screen reader reads it as nothing at all -
  // but an orchestration that has never been triggered is a fact the page does
  // hold, and it is usually why the operator opened the list.
  if (!run) return <span className={subtextClass}>never run</span>

  return (
    <span className="flex items-center gap-2">
      <RunStatusBadge status={run.status} />
      <DateTooltip date={run.created_at} />
    </span>
  )
}

// One orchestration's row.
//
// memo because each prop is stable across the renders that do not concern this
// row: the orchestration and its latest run come out of React Query's
// structural sharing, so an unchanged object keeps its identity across polls,
// and the two flags are booleans. Without it every keystroke in the search box
// and every runs poll that moved one run re-rendered every row's step chain and
// date tooltip.
const OrchestrationRow = memo(function OrchestrationRow({
  o,
  run,
  pending,
  failed,
}: {
  o: Orchestration
  run: OrchestrationRun | undefined
  pending: boolean
  failed: boolean
}) {
  return (
    <RowLink to="/orchestrations/$orchestrationId" params={{ orchestrationId: o.id }}>
      {/* whitespace-normal, because TableCell defaults to nowrap and
          an orchestration name is as long as the repo made it. In a
          560px container the 36-character name held the whole table
          wider than the card it sits in, and the outcome column
          rendered as "faile" / "runni" / "succe" - reachable only by
          scrolling the table sideways. Wrapping it is what makes the
          table fit. break-words rather than break-all for the reason
          §4 gives: the name is a structured identifier, and it
          already has hyphens to break at, so break-words only ever
          splits a name that has none.
          min-w-40 is the width floor §4 asks for alongside it, and it
          is a floor rather than a wider one on purpose: with no floor
          every name down to "patch-and-reboot" wrapped to two lines
          on the desktop render, and at min-w-48 the two descriptive
          columns together pushed "3h ago" back off the card edge at
          560. This is the value where both renders read.

          Re-checked against typical content, which is the one thing
          the render above could not tell us: every name an operator
          really types ("web-tier-restart", "nightly-patch",
          "rotate-tls") is one line here, so the floor is not costing
          the common row anything. min-w-48 was tried again and
          rendered: it buys one line back on the longest name
          ("rolling-deploy-web-tier-eu-central-1" goes from three
          stacked fragments to two) and takes that width off the
          chain, which is the more descriptive column - and at 560 it
          still cuts "8h ago" at the card edge. Left at min-w-40: the
          row it improves is the pathological one, which is the
          fallback working rather than a defect. */}
      <RowName
        to="/orchestrations/$orchestrationId"
        params={{ orchestrationId: o.id }}
        className="min-w-40 whitespace-normal break-words"
      >
        {o.name}
      </RowName>
      {/* Not RowFill, and no `w-full` either. RowFill wraps its
          child in `truncate`, which is right for a single value read
          left-to-right and wrong for a chain of identifiers - it is
          what cut the six-step row down to "drain… -> migr… ->
          resta…". And `w-full` on this cell, tried next, is a second
          bug in the other direction: it claims every spare pixel in
          the table, so the name column collapsed to its min-content
          and "rolling-deploy-web-tier-eu-central-1" rendered as four
          stacked fragments with 500px of empty table beside it.
          Letting auto layout share the width between the two
          descriptive columns is what renders both whole.
          `whitespace-normal` only undoes TableCell's nowrap, so the
          chain takes a second line rather than a horizontal scroll. */}
      <TableCell className="whitespace-normal">
        <StepFlow orchestration={o} />
      </TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {o.steps.length}
      </TableCell>
      <TableCell className="text-muted-foreground">
        <LastRun run={run} pending={pending} failed={failed} />
      </TableCell>
      <RowChevron />
    </RowLink>
  )
})

// The last outcome is the question an operator brings to this list: a workflow
// that has never run, or failed the last time it did, is the one worth opening.
// Runs come back newest first, but the comparison is explicit so the column
// cannot quietly depend on that.
export function View() {
  const [search, setSearch] = useState('')
  // isPending, not v5's isLoading: `isLoading` is `isPending && isFetching`, so a
  // first load that is paused - an offline browser, a retry inside its backoff -
  // reports false with no data yet, and the page falls straight through to the
  // first-run panel. An operator on a train was told their fleet declares no
  // orchestrations.
  const orchestrationsState = useQuery(orchestrationsQuery())
  const { data: orchestrations } = orchestrationsState
  const {
    data: runs,
    isPending: runsPending,
    isError: runsFailed,
  } = useQuery(orchestrationRunsQuery())

  // A pass over the whole run history, so it runs when the history changes
  // rather than on every keystroke in the search box. Its entries are the run
  // objects themselves, so a row whose latest run did not move keeps the same
  // `run` prop and its memo holds.
  const latestRun = useMemo(() => {
    const latest = new Map<string, OrchestrationRun>()
    for (const run of runs ?? []) {
      const seen = latest.get(run.orchestration_id)
      if (!seen || run.created_at > seen.created_at) latest.set(run.orchestration_id, run)
    }
    return latest
  }, [runs])

  const query = search.trim().toLowerCase()
  const all = orchestrations ?? NO_ORCHESTRATIONS
  // Not re-filtered when a runs poll lands: the filter reads only the
  // orchestrations and the search, and lowercases every step name of every
  // orchestration to do it.
  const shown = useMemo(
    () =>
      all.filter(
        (o) =>
          query === '' ||
          o.name.toLowerCase().includes(query) ||
          o.steps.some(
            (s) => s.name.toLowerCase().includes(query) || s.function.toLowerCase().includes(query),
          ),
      ),
    [all, query],
  )

  return (
    <div>
      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search orchestrations" />
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              {/* "steps, in order" rather than "flow": the column is the
                  execution order, which is the whole point of the object. */}
              <TableHead>steps, in order</TableHead>
              {/* Two headers reading "steps" announced the count column as
                  the same thing as the chain beside it, so a screen reader
                  heard "steps, in order" and then "steps" against "3". The
                  visible word stays short; the accessible one says what the
                  number is. */}
              <TableHead className="text-right">
                <span aria-hidden>steps</span>
                <span className="sr-only">step count</span>
              </TableHead>
              <TableHead>last run</TableHead>
              {/* The chevron column carries no meaning of its own, so it stays
                  out of the header row a screen reader announces. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          {/* ListBody is the TableBody, and it resolves pending, error, empty,
              no-matches and data in the one order that reads correctly - a
              failed fetch must not render the first-run panel, which would send
              an operator to a konfig.hcl that is fine while the unreachable
              controlplane says nothing. The four conditions were typed out here
              by hand, which is how that bug got into fourteen list pages. */}
          <ListBody
            state={orchestrationsState}
            rows={shown.length}
            filtered={query !== ''}
            colSpan={COLUMNS}
            subject="orchestrations"
            empty={{
              icon: Workflow,
              title: 'no orchestrations yet',
              hint: (
                <>
                  an orchestration runs steps in order across the fleet. declare one as an{' '}
                  <code className="text-ui">orchestration</code> block in your config repo&apos;s
                  konfig.hcl; the controlplane syncs it here, then{' '}
                  <code className="whitespace-nowrap text-ui">konfig orchestrations run</code> or a
                  schedule triggers it.
                </>
              ),
            }}
          >
            {shown.map((o) => (
              <OrchestrationRow
                key={o.id}
                o={o}
                run={latestRun.get(o.id)}
                pending={runsPending}
                failed={runsFailed}
              />
            ))}
          </ListBody>
        </Table>
      </ListCard>
    </div>
  )
}
