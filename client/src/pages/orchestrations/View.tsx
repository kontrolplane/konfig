import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Workflow } from 'lucide-react'
import { orchestrationsQuery } from '@/lib/queries/orchestrations'
import { DateTooltip } from '@/components/DateTooltip'
import {
  ListCard,
  ListEmpty,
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

const COLUMNS = 6

export function View() {
  const [search, setSearch] = useState('')
  const { data: orchestrations, isLoading } = useQuery(orchestrationsQuery())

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
              <TableHead>flow</TableHead>
              <TableHead className="text-right">steps</TableHead>
              <TableHead className="text-right">gated</TableHead>
              <TableHead>updated</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {!isLoading && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Workflow}
                title="no orchestrations yet"
                hint="declare orchestrations in your config repo's konfig.hcl; the controlplane syncs them here."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="orchestrations" />
            )}

            {shown.map((o) => {
              const gated = o.steps.filter((s) => s.require && s.require.length > 0).length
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
                    <code className="text-xs text-muted-foreground">
                      {o.steps.map((s) => s.name).join(' → ') || '—'}
                    </code>
                  </RowFill>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {o.steps.length}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {gated}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <DateTooltip date={o.updated_at} />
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
