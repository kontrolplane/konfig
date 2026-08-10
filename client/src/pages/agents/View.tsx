import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AppWindow, ChevronRight, Cpu, Database, Search, Server } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { agentsQuery, convergeSummaryQuery } from '@/lib/queries/agents'
import type { Agent, AgentStatus, ConvergeSummary } from '@/lib/api/types'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { ConvergeCounts } from '@/components/ConvergeCounts'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusBadge } from '@/components/StatusBadge'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'

const STATUSES: AgentStatus[] = ['online', 'offline', 'unreachable']

// Built-in facts every agent reports; the rest (role, environment, ...) are the
// operator-defined ones worth surfacing on the card.
const BUILTIN_FACTS = new Set([
  'os',
  'arch',
  'hostname',
  'cpus',
  'distro',
  'distro_version',
  'kernel',
  'package_manager',
  'init',
])

// A leading icon that hints at the agent's tier, so the rows are scannable by
// shape as well as by name.
function roleIcon(role: string | undefined): LucideIcon {
  if (role === 'database') return Database
  if (role === 'application') return AppWindow
  return Server
}

function AgentCard({ agent, summary }: { agent: Agent; summary?: ConvergeSummary }) {
  const facts = agent.facts ?? {}
  const osArch = facts.os && facts.arch ? `${facts.os}/${facts.arch}` : null
  const extra = Object.entries(facts)
    .filter(([key]) => !BUILTIN_FACTS.has(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, 4)
  const Icon = roleIcon(facts.role)

  return (
    <Link to="/agents/$agentId" params={{ agentId: agent.id }} className="group block">
      <Card className="p-0 transition-all hover:bg-muted/30 hover:shadow-sm hover:ring-foreground/25">
        <div className="flex items-center gap-4 px-4 py-3.5">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <Icon className="size-5" />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate font-medium">{agent.name}</span>
              <StatusBadge status={agent.status} />
            </div>
            <code className="block truncate text-xs text-muted-foreground">{agent.id}</code>
          </div>

          <div className="ml-2 hidden flex-wrap items-center gap-1.5 md:flex">
            {osArch && (
              <Badge variant="secondary" className="gap-1 font-mono font-normal">
                <Cpu />
                {osArch}
              </Badge>
            )}
            {extra.map(([key, value]) => (
              <Badge key={key} variant="outline" className="font-mono font-normal">
                {key}={value}
              </Badge>
            ))}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-4">
            <div className="text-right">
              <ConvergeCounts summary={summary} className="justify-end" />
              <div className="mt-0.5 whitespace-nowrap text-xs text-muted-foreground">
                last seen <DateTooltip date={agent.last_seen} />
              </div>
            </div>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground" />
          </div>
        </div>
      </Card>
    </Link>
  )
}

export function View() {
  const [searchInput, setSearchInput] = useState('')
  const [status, setStatus] = useState<AgentStatus | 'all'>('all')
  const query = useDebouncedValue(searchInput.trim().toLowerCase(), 300)

  const { data, isLoading } = useQuery(agentsQuery())
  const { data: summaries } = useQuery(convergeSummaryQuery())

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
      <div className="mb-4">
        <div className="flex items-center gap-2.5">
          <h1 className="text-xl font-semibold">agents</h1>
          {all.length > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
              {all.length}
            </span>
          )}
        </div>
        <p className="mt-1 text-[13px] text-muted-foreground">
          every machine registered with the control plane.
        </p>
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

      {isLoading && (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-20 rounded-xl" />
          ))}
        </div>
      )}

      {!isLoading && agents.length === 0 && !hasFilter && (
        <Card className="flex flex-col items-center gap-3 py-16 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Server className="size-5" />
          </div>
          <div className="space-y-1">
            <p className="font-medium">no agents yet</p>
            <p className="text-sm text-muted-foreground">
              start one with <code>make up</code> and it will register itself here.
            </p>
          </div>
        </Card>
      )}

      {!isLoading && agents.length === 0 && hasFilter && (
        <Card className="py-10 text-center text-sm text-muted-foreground">
          no agents match your filters.
        </Card>
      )}

      {agents.length > 0 && (
        <div className="space-y-3">
          {agents.map((a) => (
            <AgentCard key={a.id} agent={a} summary={summaries?.[a.id]} />
          ))}
        </div>
      )}
    </div>
  )
}
