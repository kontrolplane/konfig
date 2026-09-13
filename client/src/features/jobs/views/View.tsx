import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Zap } from 'lucide-react'
import type { Job } from '@/lib/api/types'
import { JOBS_PAGE, jobsQuery } from '@/features/jobs/queries'
import { PageHeader } from '@/components/PageHeader'
import { FleetFlow } from '@/components/FleetFlow'
import { DateTooltip } from '@/components/DateTooltip'
import { Pagination } from '@/components/Pagination'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const COLUMNS = 6

// The page length lives in queries.ts as JOBS_PAGE, because it is part of the
// cache key. This page used to spread jobsQuery(page) and then override its
// queryFn to pass a limit, which left the key saying only `['jobs','list',page]`
// - so this page and any caller taking the controlplane's own 500-row cap would
// have shared one cache entry and served each other's data. It is the same
// length the audit log uses: two paginated read-only logs that disagree on how
// many rows a page holds make the pager feel like a different control on each.

// How a job's completion reads.
//
// A job that returned everything it targeted is "complete" whether or not
// individual agents failed: the fan-out finished, and which agents failed is the
// detail below rather than the headline. Conflating the two would make a run
// where one host of forty failed look like a run that never finished.
// The variants stay inside the outcome family the rest of the console uses.
// `default` is the solid primary pill, so an in-flight job used to be the
// loudest thing on the page - louder than a failure - and `destructive` sat
// outside the family every other failure badge belongs to.
//
// The count comes from `job.failed`, not from `job.agents`. The list endpoint
// sends `Agents: nil` deliberately (listJobs serves the bare record plus
// summaries) and sends the roll-up in `failed` instead, so counting the agent
// array here always produced zero and the "N failed" branch below was
// unreachable on this page. A job where twelve of forty hosts failed rendered
// as a grey "complete" - the intent was in the code, only the wiring was
// missing. `agents` is still preferred when it is present, because the detail
// page passes the same shape through with the array populated.
function completion(job: Job): { label: string; variant: 'error' | 'secondary' | 'info' } {
  const failed = job.agents
    ? job.agents.filter((agent) => agent.status === 'failed').length
    : (job.failed ?? 0)
  if (failed > 0) return { label: `${failed} failed`, variant: 'error' }
  if (job.complete) return { label: 'complete', variant: 'secondary' }
  return { label: `${job.returned}/${job.total}`, variant: 'info' }
}

export function View() {
  const [page, setPage] = useState(0)
  const { data, isLoading, isError } = useQuery(jobsQuery(page + 1))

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

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>function</TableHead>
              <TableHead>triggered by</TableHead>
              <TableHead className="text-right">agents</TableHead>
              {/* "outcome" rather than "returned": the badge under it says
                  `12 failed` as often as it says `3/40`, and a column headed
                  "returned" made a failure count read as a return count. */}
              <TableHead>outcome</TableHead>
              <TableHead>started</TableHead>
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {!isLoading && isError && <ListError colSpan={COLUMNS} subject="jobs" />}

            {!isLoading && !isError && jobs.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Zap}
                title="no jobs yet"
                hint="a konfig run, a schedule or a reactor firing will appear here."
              />
            )}

            {jobs.map((job) => {
              const status = completion(job)
              return (
                <RowLink key={job.id} to="/jobs/$jobId" params={{ jobId: job.id }}>
                  <RowName to="/jobs/$jobId" params={{ jobId: job.id }}>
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
                    {job.targets}
                  </TableCell>
                  <TableCell>
                    {/* No `font-normal`: it fought the badge primitive's own
                        font-medium and made job badges lighter than every other
                        badge of the same shape. */}
                    <Badge variant={status.variant} className="tabular-nums">
                      {status.label}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <DateTooltip date={job.created_at} />
                  </TableCell>
                  <RowChevron />
                </RowLink>
              )
            })}
          </TableBody>
        </Table>
      </ListCard>

      <Pagination
        page={page}
        limit={data?.limit ?? JOBS_PAGE}
        total={total}
        onPageChange={setPage}
      />
    </div>
  )
}
