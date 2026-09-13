import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChevronRight, SearchX, Server, ServerOff } from 'lucide-react'
import { agentsQuery, convergeSummaryQuery } from '@/features/agents/queries'
import { agentsRoute } from '../routes'
import {
  fromSearchParams,
  matches,
  NOT_REPORTING,
  BEHIND_CONFIG,
  type AgentStatusFilter,
} from '@/features/agents/agent-filter'
import { gitSourceQuery } from '@/features/files/queries'
import type { Agent, ConvergeSummary } from '@/lib/api/types'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { ConvergeCounts } from '@/features/agents/components/ConvergeCounts'
import { PatchFlag } from '@/features/patch/components/PatchBadge'
import { usePatchFeature } from '@/features/patch/enabled'
import { DateTooltip } from '@/components/DateTooltip'
import { EmptyState, ListSearch } from '@/components/List'
import { PageHeader } from '@/components/PageHeader'
import { FleetFlow } from '@/components/FleetFlow'
import { StatusDot } from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { labelClass } from '@/components/typography'

// The compound filter first: it is the one the dashboard links into, and the one
// an operator reaches for most.
const STATUS_FILTERS: AgentStatusFilter[] = [
  NOT_REPORTING,
  BEHIND_CONFIG,
  'online',
  'offline',
  'unreachable',
]

// The Select hands back a bare string; match it against the filters we offer so
// the filter stays typed without asserting.
function toStatusFilter(value: string): AgentStatusFilter {
  return STATUS_FILTERS.find((s) => s === value) ?? 'all'
}

function AgentCard({
  agent,
  summary,
  summaryUnavailable,
  patch,
}: {
  agent: Agent
  summary?: ConvergeSummary
  // The summary fetch failed, which is not the same as this agent having no
  // converge on record. Same wording as the agent overview, so the two surfaces
  // cannot describe one outage two ways.
  summaryUnavailable: boolean
  patch: boolean
}) {
  const facts = agent.facts ?? {}

  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId: agent.id }}
      className="focus-ring group block rounded-xl"
    >
      <Card className="p-0 transition-all hover:bg-muted/30 hover:shadow-sm hover:ring-foreground/25">
        {/* Wraps rather than clips on a phone: an operator checking the fleet from
            a handset still gets the whole row, stacked. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3.5">
          {/* Liveness leads the row rather than sitting at its end: the name is
              what an operator scans down, and the dot qualifies the name it is
              beside. StatusDot states the status for assistive technology, so
              nothing is carried by hue alone. */}
          <StatusDot status={agent.status} />
          <span className="min-w-0 truncate font-medium">{agent.name}</span>
          {facts.ip && (
            <code className="min-w-0 truncate text-ui text-muted-foreground">{facts.ip}</code>
          )}
          {/* Only the two states worth interrupting a fleet scan for. A host that
              is up to date, or one that predates these facts, gets no badge -
              badging every row would bury the two that need patching. Nor does
              any host where the feature is off: the facts arrive regardless, but
              a flag pointing at patch work this console cannot show is noise. */}
          {patch && <PatchFlag agent={agent} />}

          <div className="ml-auto flex shrink-0 items-center gap-3">
            <div className="text-right">
              {summaryUnavailable ? (
                <span className="text-ui text-muted-foreground">convergence unavailable</span>
              ) : (
                <ConvergeCounts summary={summary} className="justify-end" />
              )}
              <div className="mt-0.5 whitespace-nowrap text-ui text-muted-foreground">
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
//
// Coverage, not activity: a resource the last converge changed and one it found
// already correct are both in the desired state now, which is the question this
// bar answers. Coerced, because a controlplane older than the changed/managed
// split sends neither field: the sum was NaN, which cleared the total's zero
// check and put a "NaN applied" legend under an unfillable bar. Missing counts
// leave the total at zero, and the card hides itself as it does before any
// converge.
//
// `fleetSize` is the whole fleet, not the number of summaries. The controlplane
// only returns a summary for an agent that converged inside its recent-task
// window (agentsConvergeSummary skips an agent whose window holds no converge),
// so a host that has gone silent is absent from this map entirely. Counting
// `Object.values(summaries).length` as the denominator therefore divided the
// converged agents by the agents we had recently heard from - and a fleet where
// half the machines had stopped reporting read "48/48 agents fully converged".
// The one number an operator would trust to mean "the fleet is fine" was at its
// most reassuring exactly when it was least true.
//
// The silent ones are named rather than folded into the count: they are not
// converged and they are not un-converged, they are unknown, and the two
// failures want different actions.
function FleetConvergence({
  summaries,
  fleetSize,
}: {
  summaries: Record<string, ConvergeSummary>
  fleetSize: number
}) {
  const list = Object.values(summaries)
  let applied = 0
  let notApplied = 0
  let converged = 0
  for (const s of list) {
    applied += (s.changed ?? 0) + (s.managed ?? 0)
    notApplied += s.not_applied ?? 0
    if ((s.not_applied ?? 0) === 0) converged += 1
  }
  const total = applied + notApplied
  const unreported = Math.max(0, fleetSize - list.length)
  if (total === 0) return null

  return (
    <Card className="mb-4 p-4">
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h2 className={labelClass}>fleet convergence</h2>
        <span className="text-ui tabular-nums text-muted-foreground">
          {converged}/{fleetSize} agents fully converged
          {unreported > 0 && (
            <>
              {' '}
              <span className="text-warning">
                ({unreported} {unreported === 1 ? 'has' : 'have'} not reported)
              </span>
            </>
          )}
        </span>
      </div>
      {/* The bar is a second reading of the counts spelled out underneath it, so
          it stays out of the accessibility tree instead of repeating them.
          `success`, not `primary`: the half beside it is bg-destructive, so this
          is one bar comparing two outcomes, and the console's outcome family
          reserves green for the healthy one. Brand blue against red read as a
          category split rather than good against bad. */}
      <div aria-hidden className="flex h-2.5 overflow-hidden rounded-full bg-muted">
        <div className="bg-success" style={{ width: `${(applied / total) * 100}%` }} />
        <div className="bg-destructive" style={{ width: `${(notApplied / total) * 100}%` }} />
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-ui font-medium tabular-nums">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-full bg-success" />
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

// View is the fleet list.
//
// The filter is the URL. Every change navigates, so the back button walks the
// filters an operator tried and a link carries what they were looking at -
// which is what turns "12 of 1000 failed to converge" into a destination. The
// debounced search text is pushed to the URL rather than held beside it, so
// there is one source of truth for what is being filtered. The server has no
// pagination or filters; the whole fleet is small enough to filter here.
export function View() {
  const search = agentsRoute.useSearch()
  const navigate = useNavigate({ from: '/agents' })
  const filter = fromSearchParams(search)

  const [searchInput, setSearchInput] = useState(filter.query)
  const query = useDebouncedValue(searchInput.trim(), 300)

  // The URL owns the filter, so the box follows history rather than only feeding
  // it. Without this the binding was one-way: the input kept whatever had been
  // typed, and the effect below saw it disagree with a URL the back button had
  // just changed and pushed the old value straight back - so Back could not
  // clear a search, which is the opposite of what the search params are for.
  useEffect(() => {
    setSearchInput((current) => (current.trim() === filter.query ? current : filter.query))
  }, [filter.query])

  useEffect(() => {
    if (query === filter.query) return
    // Only push what the box currently holds. A debounced value that has not
    // caught up with the input yet is stale by definition, and pushing it is
    // exactly how the effect above would be undone one render after it ran.
    if (query !== searchInput.trim()) return
    navigate({ search: (previous) => ({ ...previous, q: query || undefined }), replace: true })
  }, [query, searchInput, filter.query, navigate])

  const setStatus = (status: AgentStatusFilter) =>
    navigate({
      search: (previous) => ({ ...previous, status: status === 'all' ? undefined : status }),
    })

  const { data, isLoading, isError } = useQuery(agentsQuery())
  // isError matters here as much as the data: without it a failed summary fetch
  // renders every card as "not converged", which is a real fleet state and the
  // one an operator would go hunting drift over. The single-agent page has
  // always made this distinction; the fleet list quietly did not.
  const { data: summaries, isError: summariesFailed } = useQuery(convergeSummaryQuery())
  // The commit the "behind config" filter compares against. Already in cache
  // wherever the source page or the dashboard has been open.
  const { data: gitSource } = useQuery(gitSourceQuery())
  const { enabled: patchEnabled } = usePatchFeature()

  const all = data ?? []
  const agents = all.filter((agent) => matches(agent, filter, gitSource?.last_sha))
  const status = filter.status
  const hasFilter = filter.query !== '' || status !== 'all'
  const showToolbar = all.length > 0 || hasFilter

  return (
    <div>
      {/* The count is what is on screen, not what exists: a filtered view that
          shows three rows under a pill reading 400 makes the header contradict
          the list below it. The fleet total moves into the description, where it
          is the context for the number rather than a claim about the page. */}
      <PageHeader
        title="agents"
        count={agents.length}
        description={
          hasFilter
            ? `${agents.length} of ${all.length} shown; every machine registered with the control plane.`
            : 'every machine registered with the control plane.'
        }
      />

      {/* The fleet snapshot summarises the list, so it sits with the header it
          summarises. It used to come fourth, below the flow diagram, the search
          box and the clear-filters link - a summary an operator reached after
          scrolling past the controls for the thing being summarised. */}
      {!isLoading && summaries && <FleetConvergence summaries={summaries} fleetSize={all.length} />}

      <FleetFlow subject="agents" className="mb-6" />

      {showToolbar && (
        <ListSearch value={searchInput} onChange={setSearchInput} placeholder="search agents">
          <Select value={status} onValueChange={(v) => setStatus(toStatusFilter(v))}>
            <SelectTrigger className="h-8 w-40" aria-label="filter by status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">all statuses</SelectItem>
              {STATUS_FILTERS.map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ListSearch>
      )}

      {showToolbar && hasFilter && (
        <div className="mb-3">
          {/* A Button rather than a bare `<button>` with hand-written underline
              classes: the raw one had no focus ring and no disabled handling, so
              the only way back out of a filter was unreachable by keyboard. */}
          <Button
            variant="link"
            size="xs"
            className="px-0"
            onClick={() => navigate({ search: {} })}
          >
            clear filters
          </Button>
        </div>
      )}

      {isLoading && (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-20 rounded-xl" />
          ))}
        </div>
      )}

      {/* All three states go through the shared EmptyState. This page is cards
          rather than a table, so it cannot use ListEmpty's row wrapper - but it
          was hand-rolling the block inside it three times over, and the copies
          had already drifted into a different shape from the one every list page
          renders. `tone` is what keeps a failed fetch from reading like an empty
          fleet: an unreachable control plane would otherwise say "no agents
          yet", which is the opposite of what happened. */}
      {isError && (
        <Card className="py-16">
          <EmptyState
            tone="error"
            icon={ServerOff}
            title="could not load agents"
            hint="the request to the control plane failed; it may be unreachable."
          />
        </Card>
      )}

      {!isLoading && !isError && agents.length === 0 && !hasFilter && (
        <Card className="py-16">
          <EmptyState
            icon={Server}
            title="no agents yet"
            hint={
              <>
                start one with <code>make stack.up</code> and it will register itself here.
              </>
            }
          />
        </Card>
      )}

      {!isLoading && !isError && agents.length === 0 && hasFilter && (
        <Card className="py-16">
          <EmptyState
            icon={SearchX}
            title="no agents match your filters"
            hint="clear the search or widen the status filter to see the rest of the fleet."
          />
        </Card>
      )}

      {agents.length > 0 && (
        <ul className="space-y-3">
          {agents.map((a) => (
            <li key={a.id}>
              <AgentCard
                agent={a}
                summary={summaries?.[a.id]}
                summaryUnavailable={summariesFailed}
                patch={patchEnabled}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
