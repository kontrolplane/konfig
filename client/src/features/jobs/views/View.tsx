import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Zap } from 'lucide-react'
import { cn } from '@/lib/utils'
import { jobsQuery } from '@/features/jobs/queries'
import { countText, jobRollup } from '@/features/jobs/rollup'
import { PageHeader } from '@/components/PageHeader'
import { FleetFlow } from '@/components/FleetFlow'
import { DateTooltip } from '@/components/DateTooltip'
import { Pagination } from '@/components/Pagination'
import { ListBody, ListCard, RowChevron, RowFill, RowLink, RowName } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 6

// The same page length the audit log uses. Two paginated read-only logs that
// disagree on how many rows a page holds make the pager feel like a different
// control on each. The controlplane's own default for /jobs is MaxJobs (500),
// which is a cap rather than a page, so the length is stated here.
const LIMIT = 25

export function View() {
  const [page, setPage] = useState(0)
  // The whole query result, not just its data: ListBody reads `isPending` and
  // `isError` off it, which is also what stops this page re-typing the §1
  // branch order that features/list-failure.test.tsx exists to pin.
  const query = useQuery(jobsQuery(page + 1, LIMIT))
  const { data, isPlaceholderData } = query

  const jobs = data?.items ?? []
  const total = data?.total ?? 0

  return (
    <div>
      <PageHeader
        title="jobs"
        count={total}
        description={
          <>
            every fleet fan-out and what came back: a <code className="text-ui">konfig run</code>, a
            schedule firing, a reactor answering a beacon, an orchestration step. read-only history,
            not configuration.
          </>
        }
      />

      <FleetFlow subject="jobs" className="mb-6" />

      {/* Dimmed rather than replaced while a page change is in flight. The rows
          under the cursor are the previous page's and are still true, so they
          stay; what an operator must not be told is that they are the answer to
          the click they just made. The pager carries the same mark (see its
          `busy`), and neither changes the layout - a skeleton here would move
          every row on every page turn. */}
      <ListCard className={cn(isPlaceholderData && 'opacity-60')}>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>function</TableHead>
              <TableHead>triggered by</TableHead>
              <TableHead className="text-right">agents</TableHead>
              {/* "outcome", not "returned": the cell holds one reading of the
                  whole fan-out, and a returned count is only what it says when
                  nothing failed. The audit log's verdict column is named the
                  same way. */}
              <TableHead>outcome</TableHead>
              <TableHead>started</TableHead>
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          {/* `filtered` is left at its default: this page has no filter of its
              own, so zero rows is always "nothing here yet". The controlplane
              does offer trigger and status filters on /jobs and the console
              offers neither yet; when it does, that is the flag to set. */}
          <ListBody
            state={query}
            rows={jobs.length}
            colSpan={COLUMNS}
            subject="jobs"
            empty={{
              icon: Zap,
              title: 'no jobs yet',
              hint: 'a konfig run, a schedule or a reactor firing will appear here.',
            }}
          >
            {jobs.map((job) => {
              // One reading for the fan-out, shared with the detail page. It
              // reads `failed` here because the list endpoint sends `agents:
              // null` - this page used to count failures out of that null and
              // therefore always found none, so a run where two hosts of a
              // hundred failed sat in the table as a plain grey "complete".
              const rollup = jobRollup(job)
              return (
                <RowLink key={job.id} to="/jobs/$jobId" params={{ jobId: job.id }}>
                  {/* A cell that wraps, and deliberately with no width floor.
                      The floor this carried (`min-w-56`, with the value capped
                      at `max-w-lg` inside) was there for a `function` holding a
                      whole command line, and the render showed it cost more
                      than it bought: because the RowFill beside it claims every
                      spare pixel, 224px is what the column then takes at any
                      container size, and at 560 the row's own `started` and
                      chevron were pushed outside the card - the same
                      sideways-scroll the floor was added to prevent, moved one
                      column along. Wide, the floor starved the outcome column
                      to its min-content and left the badges wrapping to three
                      lines beside 200px of empty trigger cell.
                      It was also guarding a shape the controlplane will not
                      send: `function` is the fleet function name, and
                      resolveFunction rejects anything outside its vocabulary
                      (ping, command, query, package, service, file, reboot,
                      converge). The command line lives in `args.command`, which
                      the detail page renders. So one short word is the real
                      content, min-content is enough for it, and the floor was
                      buying nothing.
                      `whitespace-normal` and `break-words` stay as the
                      degradation for a word longer than we expect: ui/table's
                      cell is `whitespace-nowrap`, and with the wrapping off a
                      long value overflowed its cell and painted across the
                      trigger, agent count and outcome beside it - three columns
                      of a row rendered on top of each other. `break-words`,
                      never `break-all` (§4): min-content stays the longest
                      word, so a command would wrap at its spaces rather than
                      being sliced into `--n`/`o-pager`. */}
                  <RowName
                    to="/jobs/$jobId"
                    params={{ jobId: job.id }}
                    className="whitespace-normal break-words"
                  >
                    {job.function}
                  </RowName>
                  {/* What caused it, when it was not a person. An operator's own
                      run says so rather than leaving the column blank, which
                      would read as missing data. */}
                  <RowFill>
                    {job.trigger ? (
                      <span className="text-muted-foreground">{job.trigger}</span>
                    ) : (
                      <span className="text-muted-foreground/50">an operator</span>
                    )}
                  </RowFill>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {countText(rollup.total)}
                  </TableCell>
                  <TableCell className="min-w-48">
                    {/* No `font-normal`: it fought the badge primitive's own
                        font-medium and made job badges lighter than every other
                        badge of the same shape. The full sentence is the title
                        rather than the label because the label has to fit a
                        table cell; both carry the counts, so neither depends on
                        the colour to be read.
                        shape="block" because this label carries counts rather
                        than being one of our short words (§3), and as a nowrap
                        pill its min-content - `no agents targeted` is the
                        longest - was 145px of column that no narrowing could
                        recover: at 560 the render cut the pills off mid-word at
                        the card edge, `2 of 100 faile`, on the one column this
                        page exists for. Block-shaped it wraps instead.
                        The `min-w-48` on the cell is the other half of that,
                        and leaving it off was a mistake worth naming: shape
                        block alone made the column *wrappable*, and RowFill
                        then took everything it could. `width: 100%` on the
                        trigger cell makes CSS auto table layout hand every
                        other column its **min-content**, and WebKit's
                        min-content under `overflow-wrap: break-word` is about
                        one word, so at plain desktop width - not 560 - the
                        typical fleet render read `comp`/`lete`,
                        `4/10`/`0`/`retu`/`rned` and `1 of`/`8`/`fail`/`ed`:
                        four-line ladders, sliced mid-word, beside 600px of
                        empty trigger cell (§8 defects 2, 3, 4, 5). 12rem is
                        what the counting labels need, and it is spare width
                        the trigger column is not using at any width where the
                        table is not already scrolling - Table's own container
                        is `overflow-x-auto`, so the narrow case is a scroll
                        rather than the clipping the floor was dropped over.
                        Not wider: `no agents targeted` is the one label 12rem
                        does not hold, and it breaks at its spaces onto two
                        lines, which reads. */}
                    <Badge
                      variant={rollup.variant}
                      shape="block"
                      title={rollup.detail}
                      className="tabular-nums"
                    >
                      {rollup.label}
                    </Badge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    <DateTooltip date={job.created_at} />
                  </TableCell>
                  <RowChevron />
                </RowLink>
              )
            })}
          </ListBody>
        </Table>
      </ListCard>

      {/* `data?.limit` rather than LIMIT: the controlplane clamps a page length
          it will not serve, and a pager computing its page count from a length
          the server ignored puts the reader on a page that does not exist. */}
      <Pagination
        page={page}
        limit={data?.limit ?? LIMIT}
        total={total}
        busy={isPlaceholderData}
        onPageChange={setPage}
      />
    </div>
  )
}
