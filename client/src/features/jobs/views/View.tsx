import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Zap } from 'lucide-react'
import type { Job } from '@/lib/api/types'
import { jobsQuery } from '@/features/jobs/queries'
import { PageHeader } from '@/components/PageHeader'
import { DateTooltip } from '@/components/DateTooltip'
import { Pagination } from '@/components/Pagination'
import {
  ListCard,
  ListEmpty,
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

// How a job's completion reads.
//
// A job that returned everything it targeted is "complete" whether or not
// individual agents failed: the fan-out finished, and which agents failed is the
// detail below rather than the headline. Conflating the two would make a run
// where one host of forty failed look like a run that never finished.
function completion(job: Job): { label: string; variant: 'default' | 'secondary' | 'destructive' } {
  const failed = job.agents?.filter((agent) => agent.status === 'failed').length ?? 0
  if (failed > 0) return { label: `${failed} failed`, variant: 'destructive' }
  if (job.complete) return { label: 'complete', variant: 'secondary' }
  return { label: `${job.returned}/${job.total}`, variant: 'default' }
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
            every fleet fan-out and what came back: a <code className="text-xs">konfig run</code>, a
            schedule firing, a reactor answering a beacon, an orchestration step. read-only history,
            not configuration.
          </>
        }
      />

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>function</TableHead>
              <TableHead>triggered by</TableHead>
              <TableHead className="text-right">agents</TableHead>
              <TableHead>returned</TableHead>
              <TableHead>started</TableHead>
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {isError && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={COLUMNS}
                  className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
                >
                  jobs could not be loaded; the request to the controlplane failed.
                </TableCell>
              </TableRow>
            )}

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
                    <Badge variant={status.variant} className="font-normal tabular-nums">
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

      <Pagination page={page} limit={data?.limit ?? 20} total={total} onPageChange={setPage} />
    </div>
  )
}
