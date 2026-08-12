import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Zap } from 'lucide-react'
import { reactorsQuery } from '@/lib/queries/reactors'
import { reactorPattern, reactorTarget } from '@/lib/reactor'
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

export function View() {
  const [search, setSearch] = useState('')
  const { data: reactors, isLoading } = useQuery(reactorsQuery())

  const query = search.trim().toLowerCase()
  const all = reactors ?? []
  const shown = all.filter(
    (r) =>
      query === '' ||
      r.name.toLowerCase().includes(query) ||
      reactorPattern(r).toLowerCase().includes(query) ||
      reactorTarget(r).toLowerCase().includes(query),
  )

  return (
    <div>
      {all.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search reactors" />
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>on</TableHead>
              <TableHead>action</TableHead>
              <TableHead>target</TableHead>
              <TableHead>updated</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {!isLoading && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Zap}
                title="no reactors yet"
                hint="declare reactors in your config repo's konfig.hcl; the controlplane syncs them here."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="reactors" />
            )}

            {shown.map((reactor) => (
              <RowLink
                key={reactor.id}
                to="/reactors/$reactorId"
                params={{ reactorId: reactor.id }}
              >
                <RowName to="/reactors/$reactorId" params={{ reactorId: reactor.id }}>
                  {reactor.name}
                </RowName>
                <TableCell>
                  <code className="text-xs text-muted-foreground">{reactorPattern(reactor)}</code>
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{reactor.action}</Badge>
                </TableCell>
                <RowFill>
                  {reactorTarget(reactor) ? (
                    <code className="text-xs text-muted-foreground">{reactorTarget(reactor)}</code>
                  ) : (
                    <span className="text-xs text-muted-foreground">matching agents</span>
                  )}
                </RowFill>
                <TableCell className="text-muted-foreground">
                  <DateTooltip date={reactor.updated_at} />
                </TableCell>
                <RowChevron />
              </RowLink>
            ))}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  )
}
