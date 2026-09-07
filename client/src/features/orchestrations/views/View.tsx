import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Workflow } from 'lucide-react'
import type { Orchestration, OrchestrationRun } from '@/lib/api/types'
import { orchestrationRunsQuery, orchestrationsQuery } from '@/features/orchestrations/queries'
import { DateTooltip } from '@/components/DateTooltip'
import { RunStatusBadge } from '@/components/StatusBadge'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const COLUMNS = 5

// The run outcome goes through the shared RunStatusBadge: this page and the
// runs list each carried a verbatim copy of the same status-to-variant map, so
// retuning one changed half the console's outcomes and left the other half
// behind.

// The step order as the chain it is, rather than as one run-on string. Each name
// is its own chip, so where one step ends and the next begins survives a long
// chain truncating at the edge of the cell.
function StepFlow({ orchestration }: { orchestration: Orchestration }) {
  const names = orchestration.steps.map((s) => s.name)
  if (names.length === 0) return <span className="text-muted-foreground/50">&mdash;</span>

  return (
    <span className="flex min-w-0 items-center gap-1.5" title={names.join(' → ')}>
      {names.map((name, i) => (
        <span key={name} className="flex min-w-0 items-center gap-1.5">
          {i > 0 && <span className="shrink-0 text-muted-foreground/50">&rarr;</span>}
          <code className="min-w-0 truncate rounded bg-muted/60 px-1.5 py-0.5 text-2xs">
            {name}
          </code>
        </span>
      ))}
    </span>
  )
}

// The last outcome is the question an operator brings to this list: a workflow
// that has never run, or failed the last time it did, is the one worth opening.
// Runs come back newest first, but the comparison is explicit so the column
// cannot quietly depend on that.
export function View() {
  const [search, setSearch] = useState('')
  const { data: orchestrations, isLoading, isError } = useQuery(orchestrationsQuery())
  const { data: runs } = useQuery(orchestrationRunsQuery())

  const latestRun = new Map<string, OrchestrationRun>()
  for (const run of runs ?? []) {
    const seen = latestRun.get(run.orchestration_id)
    if (!seen || run.created_at > seen.created_at) latestRun.set(run.orchestration_id, run)
  }

  const query = search.trim().toLowerCase()
  const all = orchestrations ?? []
  const shown = all.filter(
    (o) =>
      query === '' ||
      o.name.toLowerCase().includes(query) ||
      o.steps.some(
        (s) => s.name.toLowerCase().includes(query) || s.function.toLowerCase().includes(query),
      ),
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
              <TableHead className="text-right">steps</TableHead>
              <TableHead>last run</TableHead>
              {/* The chevron column carries no meaning of its own, so it stays
                  out of the header row a screen reader announces. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {/* A failed fetch must not read as an empty list: an operator would go
                looking for a missing konfig.hcl declaration instead of an
                unreachable controlplane. */}
            {!isLoading && isError && <ListError colSpan={COLUMNS} subject="orchestrations" />}

            {!isLoading && !isError && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Workflow}
                title="no orchestrations yet"
                hint={
                  <>
                    an orchestration runs steps in order across the fleet. declare one as an{' '}
                    <code className="text-ui">orchestration</code> block in your config repo&apos;s
                    konfig.hcl; the controlplane syncs it here, then{' '}
                    <code className="whitespace-nowrap text-ui">konfig orchestrations run</code> or
                    a schedule triggers it.
                  </>
                }
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="orchestrations" />
            )}

            {shown.map((o) => {
              const run = latestRun.get(o.id)
              return (
                <RowLink
                  key={o.id}
                  to="/orchestrations/$orchestrationId"
                  params={{ orchestrationId: o.id }}
                >
                  <RowName to="/orchestrations/$orchestrationId" params={{ orchestrationId: o.id }}>
                    {o.name}
                  </RowName>
                  <RowFill>
                    <StepFlow orchestration={o} />
                  </RowFill>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {o.steps.length}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {run ? (
                      <span className="flex items-center gap-2">
                        <RunStatusBadge status={run.status} />
                        <DateTooltip date={run.created_at} />
                      </span>
                    ) : (
                      // The same absent-value glyph StepFlow uses one column
                      // over, rather than a sentence at full foreground: a
                      // workflow that has never run is a blank, not a state.
                      <span className="text-muted-foreground/50">&mdash;</span>
                    )}
                  </TableCell>
                  <RowChevron />
                </RowLink>
              )
            })}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  )
}
