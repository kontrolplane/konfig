import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Search, Server } from 'lucide-react'
import { agentsQuery } from '@/lib/queries/agents'
import type { AgentStatus } from '@/lib/api/types'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusBadge } from '@/components/StatusBadge'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const STATUSES: AgentStatus[] = ['online', 'offline', 'unreachable']

export function View() {
  const [searchInput, setSearchInput] = useState('')
  const [status, setStatus] = useState<AgentStatus | 'all'>('all')
  const query = useDebouncedValue(searchInput.trim().toLowerCase(), 300)

  const { data, isLoading } = useQuery(agentsQuery())

  // The server has no pagination or filters; the whole fleet is small enough
  // to filter here.
  const all = data ?? []
  const agents = all.filter(
    (a) =>
      (status === 'all' || a.status === status) &&
      (query === '' || a.name.toLowerCase().includes(query) || a.id.toLowerCase().includes(query)),
  )
  const hasFilter = query !== '' || status !== 'all'
  const showToolbar = all.length > 0 || hasFilter

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">agents</h1>
      </div>

      {showToolbar && (
        <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="search agents"
              className="h-8 pl-8"
            />
          </div>
          <Select value={status} onValueChange={(v) => setStatus(v as AgentStatus | 'all')}>
            <SelectTrigger className="h-8 w-40">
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
        </div>
      )}

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>name</TableHead>
              <TableHead>id</TableHead>
              <TableHead>status</TableHead>
              <TableHead>os / arch</TableHead>
              <TableHead>last seen</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell colSpan={5} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {!isLoading && agents.length === 0 && !hasFilter && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Server className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no agents yet</p>
                      <p className="text-sm text-muted-foreground">
                        start one with <code>make up</code> and it will register itself here.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading && agents.length === 0 && hasFilter && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                  no agents match your filters.
                </TableCell>
              </TableRow>
            )}

            {agents.map((a) => (
              <TableRow key={a.id}>
                <TableCell className="px-4 py-3">
                  <Link
                    to="/agents/$agentId"
                    params={{ agentId: a.id }}
                    className="font-medium hover:underline"
                  >
                    {a.name}
                  </Link>
                </TableCell>
                <TableCell className="px-4 py-3 text-muted-foreground">
                  <code className="text-xs">{a.id.slice(0, 8)}</code>
                </TableCell>
                <TableCell className="px-4 py-3">
                  <StatusBadge status={a.status} />
                </TableCell>
                <TableCell className="px-4 py-3 text-muted-foreground">
                  {a.facts?.os && a.facts?.arch ? `${a.facts.os} / ${a.facts.arch}` : '-'}
                </TableCell>
                <TableCell className="px-4 py-3 text-muted-foreground">
                  <DateTooltip date={a.last_seen} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
