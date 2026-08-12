import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Search, Server } from 'lucide-react'
import { cn } from '@/lib/utils'
import { agentsQuery, convergeSummaryQuery } from '@/lib/queries/agents'
import type { Agent, AgentStatus, ConvergeSummary } from '@/lib/api/types'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { ConvergeCounts } from '@/components/ConvergeCounts'
import { DateTooltip } from '@/components/DateTooltip'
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

// The leading status light: a coloured dot (with a soft ring) that reads the
// agent's liveness at a glance in place of a tier icon or a text badge.
const STATUS_DOT: Record<AgentStatus, string> = {
  online: 'bg-green-500 ring-green-500/20',
  offline: 'bg-muted-foreground/40 ring-muted-foreground/10',
  unreachable: 'bg-amber-500 ring-amber-500/20',
}

function AgentCard({ agent, summary }: { agent: Agent; summary?: ConvergeSummary }) {
  const facts = agent.facts ?? {}

  return (
    <Link to="/agents/$agentId" params={{ agentId: agent.id }} className="group block">
      <Card className="p-0 transition-all hover:bg-muted/30 hover:shadow-sm hover:ring-foreground/25">
        <div className="flex items-center gap-3 px-4 py-3.5">
          <span
            className={cn('size-2.5 shrink-0 rounded-full ring-4', STATUS_DOT[agent.status])}
            title={agent.status}
          />

          <span className="min-w-0 truncate font-medium">{agent.name}</span>
          {facts.ip && <code className="shrink-0 text-xs text-muted-foreground">{facts.ip}</code>}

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

// A cheap fleet-wide convergence snapshot from the per-agent summaries already
// loaded for the cards: one proportion bar of applied vs not-applied resources
// across the whole fleet, plus how many agents are fully converged. A snapshot,
// not history: it reflects each agent's last converge.
function FleetConvergence({ summaries }: { summaries: Record<string, ConvergeSummary> }) {
  const list = Object.values(summaries)
  let applied = 0
  let notApplied = 0
  let converged = 0
  for (const s of list) {
    applied += s.applied
    notApplied += s.not_applied
    if (s.not_applied === 0) converged += 1
  }
  const total = applied + notApplied
  if (total === 0) return null

  return (
    <Card className="mb-4 p-4">
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          fleet convergence
        </h2>
        <span className="text-xs tabular-nums text-muted-foreground">
          {converged}/{list.length} agents fully converged
        </span>
      </div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-muted">
        <div className="bg-green-500" style={{ width: `${(applied / total) * 100}%` }} />
        <div className="bg-destructive" style={{ width: `${(notApplied / total) * 100}%` }} />
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium">
        <span className="inline-flex items-center gap-1.5 text-green-600 dark:text-green-500">
          <span className="size-2 rounded-full bg-green-500" />
          {applied} applied
        </span>
        {notApplied > 0 && (
          <span className="inline-flex items-center gap-1.5 text-destructive">
            <span className="size-2 rounded-full bg-destructive" />
            {notApplied} not applied
          </span>
        )}
      </div>
    </Card>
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

      {!isLoading && summaries && <FleetConvergence summaries={summaries} />}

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
