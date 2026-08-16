import type React from 'react'
import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChevronRight, Server, X } from 'lucide-react'
import { agentsQuery, convergeSummaryQuery } from '@/lib/queries/agents'
import { agentsRoute } from '@/router'
import { factLabel, fromSearchParams, matches, parseFact } from '@/lib/agent-filter'
import type { Agent, AgentStatus, ConvergeSummary } from '@/lib/api/types'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { ConvergeCounts } from '@/components/ConvergeCounts'
import { DateTooltip } from '@/components/DateTooltip'
import { ListSearch } from '@/components/List'
import { PageHeader } from '@/components/PageHeader'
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

// The Select hands back a bare string; match it against the statuses we offer so
// the filter stays typed without asserting.
function toStatusFilter(value: string): AgentStatus | 'all' {
  return STATUSES.find((s) => s === value) ?? 'all'
}

function AgentCard({ agent, summary }: { agent: Agent; summary?: ConvergeSummary }) {
  const facts = agent.facts ?? {}

  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId: agent.id }}
      className="group block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <Card className="p-0 transition-all hover:bg-muted/30 hover:shadow-sm hover:ring-foreground/25">
        {/* Wraps rather than clips on a phone: an operator checking the fleet from
            a handset still gets the whole row, stacked. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3.5">
          <span className="min-w-0 truncate font-medium">{agent.name}</span>
          {facts.ip && (
            <code className="min-w-0 truncate text-xs text-muted-foreground">{facts.ip}</code>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-3">
            {/* Liveness as a text badge, not a coloured dot: colour alone does not
                survive a monochrome display or a colour-blind operator, and status
                colour is owned by StatusBadge. */}
            <StatusBadge status={agent.status} />
            <div className="text-right">
              <ConvergeCounts summary={summary} className="justify-end" />
              <div className="mt-0.5 whitespace-nowrap text-xs text-muted-foreground">
                last seen <DateTooltip date={agent.last_seen} />
              </div>
            </div>
            <ChevronRight
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
            />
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
    // Coverage, not activity: a resource the last converge changed and one it
    // found already correct are both in the desired state now, which is the
    // question this bar answers.
    //
    // Coerced, because a controlplane older than the changed/managed split sends
    // neither field: the sum was NaN, which cleared the total's zero check and
    // put a "NaN applied" legend under an unfillable bar. Missing counts leave
    // the total at zero, and the card hides itself as it does before any converge.
    applied += (s.changed ?? 0) + (s.managed ?? 0)
    notApplied += s.not_applied ?? 0
    if ((s.not_applied ?? 0) === 0) converged += 1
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
      {/* The bar is a second reading of the counts spelled out underneath it, so
          it stays out of the accessibility tree instead of repeating them. */}
      <div aria-hidden className="flex h-2.5 overflow-hidden rounded-full bg-muted">
        <div className="bg-primary" style={{ width: `${(applied / total) * 100}%` }} />
        <div className="bg-destructive" style={{ width: `${(notApplied / total) * 100}%` }} />
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-medium tabular-nums">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-full bg-primary" />
          {applied} applied
        </span>
        {notApplied > 0 && (
          <span className="inline-flex items-center gap-1.5 text-destructive">
            <span aria-hidden className="size-2 rounded-full bg-destructive" />
            {notApplied} not applied
          </span>
        )}
      </div>
    </Card>
  )
}

export function View() {
  // The filter is the URL. Every change navigates, so the back button walks the
  // filters an operator tried and a link carries what they were looking at -
  // which is what turns "12 of 1000 failed to converge" into a destination.
  const search = agentsRoute.useSearch()
  const navigate = useNavigate({ from: '/agents' })
  const filter = fromSearchParams(search)

  const [searchInput, setSearchInput] = useState(filter.query)
  const query = useDebouncedValue(searchInput.trim(), 300)
  const [factInput, setFactInput] = useState('')

  // The debounced text is pushed to the URL rather than held beside it, so there
  // is one source of truth for what is being filtered.
  useEffect(() => {
    if (query === filter.query) return
    navigate({ search: (previous) => ({ ...previous, q: query || undefined }), replace: true })
  }, [query, filter.query, navigate])

  const setStatus = (status: AgentStatus | 'all') =>
    navigate({
      search: (previous) => ({ ...previous, status: status === 'all' ? undefined : status }),
    })

  const addFact = (raw: string) => {
    const parsed = parseFact(raw)
    if (!parsed) return
    const next = [...filter.facts, parsed]
    setFactInput('')
    navigate({ search: (previous) => ({ ...previous, fact: next.map(factLabel) }) })
  }

  const removeFact = (index: number) => {
    const next = filter.facts.filter((_, i) => i !== index)
    navigate({
      search: (previous) => ({ ...previous, fact: next.length ? next.map(factLabel) : undefined }),
    })
  }

  const { data, isLoading, isError } = useQuery(agentsQuery())
  const { data: summaries } = useQuery(convergeSummaryQuery())

  // The server has no pagination or filters; the whole fleet is small enough
  // to filter here.
  const all = data ?? []
  const agents = all.filter((agent) => matches(agent, filter))
  const status = filter.status
  const hasFilter = filter.query !== '' || status !== 'all' || filter.facts.length > 0
  const showToolbar = all.length > 0 || hasFilter

  return (
    <div>
      <PageHeader
        title="agents"
        count={all.length}
        description="every machine registered with the control plane."
      />

      {showToolbar && (
        <ListSearch value={searchInput} onChange={setSearchInput} placeholder="search agents">
          <Select value={status} onValueChange={(v) => setStatus(toStatusFilter(v))}>
            <SelectTrigger className="h-8 w-40" aria-label="filter by status">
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
        </ListSearch>
      )}

      {/* Fact filtering: the axis the fleet is actually organised on, and the
          one the search box could not reach. The syntax is the CLI's, so an
          operator types what they already know. */}
      {showToolbar && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <form
            onSubmit={(event: React.FormEvent) => {
              event.preventDefault()
              addFact(factInput)
            }}
          >
            <Input
              value={factInput}
              onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                setFactInput(event.target.value)
              }
              placeholder="filter by fact: role=web, env!=prod, datacenter"
              aria-label="filter by fact"
              className="h-8 w-72"
            />
          </form>
          {filter.facts.map((fact, index) => (
            <Badge
              key={factLabel(fact)}
              variant="secondary"
              className="gap-1 font-mono font-normal"
            >
              {factLabel(fact)}
              <button
                type="button"
                onClick={() => removeFact(index)}
                aria-label={`remove filter ${factLabel(fact)}`}
                className="text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden className="size-3" />
              </button>
            </Badge>
          ))}
          {hasFilter && (
            <button
              type="button"
              onClick={() => navigate({ search: {} })}
              className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
            >
              clear filters
            </button>
          )}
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

      {/* An unreachable control plane would otherwise render as "no agents yet",
          which reads as an empty fleet, the opposite of what happened. */}
      {isError && (
        <Card className="py-10 text-center text-sm text-muted-foreground">
          could not load agents. the request to the control plane failed.
        </Card>
      )}

      {!isLoading && !isError && agents.length === 0 && !hasFilter && (
        <Card className="flex flex-col items-center gap-3 py-16 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <Server aria-hidden className="size-5" />
          </div>
          <div className="space-y-1">
            <p className="font-medium">no agents yet</p>
            <p className="text-sm text-muted-foreground">
              start one with <code>make stack.up</code> and it will register itself here.
            </p>
          </div>
        </Card>
      )}

      {!isLoading && !isError && agents.length === 0 && hasFilter && (
        <Card className="py-10 text-center text-sm text-muted-foreground">
          no agents match your filters.
        </Card>
      )}

      {agents.length > 0 && (
        <ul className="space-y-3">
          {agents.map((a) => (
            <li key={a.id}>
              <AgentCard agent={a} summary={summaries?.[a.id]} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
