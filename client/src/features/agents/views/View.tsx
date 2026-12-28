import { memo, useEffect, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ChevronRight, RefreshCw, SearchX, Server, ServerOff } from 'lucide-react'
import { agentsQuery, convergeSummaryQuery } from '@/features/agents/queries'
import { agentsRoute } from '../routes'
import {
  compileFilter,
  fromSearchParams,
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
import { cn } from '@/lib/utils'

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

// One identity for "no fleet yet", so the filtered list below memoises against
// a stable input instead of a fresh `[]` on every render before the first answer.
const NO_AGENTS: Agent[] = []

// Memoised because the fleet can be thousands of cards and View re-renders far
// more often than any one card changes: every keystroke in the search box (the
// input state lives here, ahead of the debounce), the converge summary's own
// poll, the git source read. Unmemoised, each of those re-rendered every card,
// and every card's DateTooltip formats its instant through toLocaleString,
// which builds a fresh Intl formatter per call - thousands of them per
// keystroke. The props are all stable across those renders: TanStack's
// structural sharing keeps an unchanged agent's object and an unchanged
// summary's object by reference across polls, and the rest are booleans.
const AgentCard = memo(function AgentCard({
  agent,
  summary,
  summaryPending,
  summaryUnavailable,
  patch,
}: {
  agent: Agent
  summary?: ConvergeSummary
  // The summary has not arrived yet, which is a third thing again: the fleet
  // list and the converge roll-up are two requests, so a cached fleet renders
  // before the summaries answer. Without this every card on a healthy fleet
  // spent that window reading "not converged" - the one reading on this row an
  // operator would drop what they were doing for.
  summaryPending: boolean
  // The summary fetch failed, which is not the same as this agent having no
  // converge on record. Same wording as the agent overview, so the two surfaces
  // cannot describe one outage two ways.
  summaryUnavailable: boolean
  patch: boolean
  // Not read. The time of the last successful fleet poll, passed only so a
  // card re-renders on each one: "last seen 4m ago" is computed against the
  // browser's clock at render, so an offline host - whose object structural
  // sharing keeps identical poll after poll - would otherwise freeze its
  // relative time once memo stopped the unrelated re-renders that used to
  // advance it. One re-render per successful poll is the cadence a live fleet
  // already had (heartbeats change some agent on nearly every poll); what memo
  // removes is everything in between.
  refreshedAt: number
}) {
  const facts = agent.facts ?? {}

  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId: agent.id }}
      className="focus-ring group block rounded-xl"
    >
      {/* content-visibility lets the browser skip layout and paint for cards
          scrolled out of view, which on a fleet of thousands is most of them -
          on first render and again on every poll that touches their text. On
          the Card and not the li or the Link: it implies paint containment,
          which would clip the Link's outset focus ring, while the Card already
          clips its own contents (overflow-hidden) and its own hover ring and
          shadow are not contents. The intrinsic height is the card's
          single-line height, and `auto` swaps in the measured height once a
          card has rendered, so the scrollbar does not jump as cards wrap. */}
      <Card className="p-0 transition-all [contain-intrinsic-size:auto_72px] [content-visibility:auto] hover:bg-muted/30 hover:shadow-sm hover:ring-foreground/25">
        {/* Wraps rather than clips on a phone: an operator checking the fleet from
            a handset still gets the whole row, stacked. */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3.5">
          {/* Liveness leads the row rather than sitting at its end: the name is
              what an operator scans down, and the dot qualifies the name it is
              beside. StatusDot states the status for assistive technology, so
              nothing is carried by hue alone. */}
          <StatusDot status={agent.status} />
          {/* The dot's word, on screen and not only in the accessibility tree.
              StatusBadge.tsx states the trade its trigger makes - a span, so a
              card-wide anchor keeps its single tab stop - and names the
              consequence it leaves to the call site: the status word becomes
              pointer-only, so a sighted keyboard operator scanning the fleet
              gets hue and nothing else, which is the one reading colour alone
              may never carry. Saying it here is the call-site half of that
              decision. aria-hidden because StatusDot already carries the
              sr-only word, and "online online" on every card of a 200-host
              fleet is worse than either alone. Not a StatusBadge: a pill per
              row outweighs the name it qualifies, and beside the patch flag it
              would be two pills competing on one line. */}
          <span aria-hidden className="shrink-0 text-ui text-muted-foreground">
            {agent.status}
          </span>
          {/* break-words and not `truncate`. A hostname is the row's identity and
              there is nothing else on the card that carries it - no tooltip, no
              second copy - so clipping it leaves an operator with no way to read
              which host they are looking at. Rendered at a 340px card (a 375px
              handset once Layout's inset is off) the truncating version read
              "observability-node-exporter-07.eu-cent…", which loses the
              datacentre and the environment; break-words wraps the same name
              onto a second line instead. Identical when it fits, which is every
              desktop width. Not break-all: §4 - a dotted name has break
              opportunities of its own, and collapsing min-content to one
              character is what made other pages stack a name one fragment per
              line. */}
          <span className="min-w-0 break-words font-medium">{agent.name}</span>
          {facts.ip && (
            <code className="min-w-0 break-words text-ui text-muted-foreground">{facts.ip}</code>
          )}
          {/* Only the two states worth interrupting a fleet scan for. A host that
              is up to date, or one that predates these facts, gets no badge -
              badging every row would bury the two that need patching. Nor does
              any host where the feature is off: the facts arrive regardless, but
              a flag pointing at patch work this console cannot show is noise. */}
          {patch && <PatchFlag agent={agent} />}

          {/* Not shrink-0, which is what this was. The readings inside are the
              widest thing on the card - "128 changed / 1044 managed / 37 not
              applied" is about 300px - and shrink-0 meant that once the card was
              narrower than that the block simply overran the card, where Card's
              own overflow-hidden cut it off: at a 340px card the render read
              "37 not a" and "last seen", with the chevron gone entirely. The one
              count worth acting on, clipped mid-word.

              Allowed to shrink, it wraps instead: ConvergeCounts is already a
              flex-wrap row, so the counts take two lines. Nothing changes at any
              width where the block fits, because ml-auto claims positive free
              space before flex-shrink is ever consulted. No min-w-0 here,
              deliberately - the automatic minimum size (min-content) is the
              floor we want, which is the widest single reading rather than zero,
              so "last seen 1h ago" can never be squeezed into a broken line. */}
          <div className="ml-auto flex items-center gap-3">
            <div className="text-right">
              {summaryPending ? (
                // Not ConvergeCounts with no summary: that renders "not
                // converged", which is a real fleet state and the one thing on
                // this row worth chasing. The skeleton is hidden and the word
                // is what is announced, as InventoryRow does it, because the
                // whole card is one link - a bare graphic inside its
                // accessible name reads as a count of nothing.
                <>
                  <Skeleton aria-hidden className="ml-auto h-4 w-24" />
                  <span className="sr-only">loading convergence</span>
                </>
              ) : summaryUnavailable ? (
                <span className="text-ui text-muted-foreground">convergence unavailable</span>
              ) : (
                // hints={false} because the whole card is one anchor, and
                // ConvergeCounts' explanations are HintTooltip, which is a real
                // button. Nesting a button in an anchor is invalid and adds two
                // tab stops per card - 600 instead of 200 on a full fleet. The
                // sentences survive as sr-only text on the same elements; the
                // pointer tooltip is the only thing lost, and the agent page
                // (where this renders outside an anchor) still has it.
                <ConvergeCounts summary={summary} hints={false} className="justify-end" />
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
})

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
// Walked over the fleet rather than over `Object.values(summaries)`, which is
// the same correction the per-row reading needed one level up. The roll-up used
// to denominate by the number of summaries it had - so a fleet of twenty where
// three hosts had ever converged read "3/3 agents fully converged", which is a
// green bar and a clean sentence describing three machines out of twenty. It
// also counted a summary still held for a deregistered agent as a member of a
// fleet that no longer contains it. Iterating the fleet makes the denominator
// the fleet, and the hosts with nothing on record are stated rather than
// quietly left out of both halves of the fraction.
//
// Memoised for the same reason as AgentCard: both props keep their identity
// across a keystroke, so the walk over the whole fleet runs when the fleet or
// the summaries change and not on every letter typed into the search box.
const FleetConvergence = memo(function FleetConvergence({
  agents,
  summaries,
}: {
  agents: Agent[]
  summaries: Record<string, ConvergeSummary>
}) {
  let applied = 0
  let notApplied = 0
  let converged = 0
  let noRecord = 0
  for (const agent of agents) {
    const s = summaries[agent.id]
    if (!s) {
      noRecord += 1
      continue
    }
    applied += (s.changed ?? 0) + (s.managed ?? 0)
    notApplied += s.not_applied ?? 0
    if ((s.not_applied ?? 0) === 0) converged += 1
  }
  const total = applied + notApplied
  if (total === 0) return null

  return (
    <Card className="mb-4 p-4">
      <div className="mb-2.5 flex items-baseline justify-between gap-3">
        <h2 className={labelClass}>fleet convergence</h2>
        <span className="text-ui tabular-nums text-muted-foreground">
          {converged}/{agents.length} agents fully converged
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
        {/* Named rather than netted out of the fraction. These hosts are not
            converged and not unconverged; the bar above cannot represent them
            at all, because it is a proportion of resources and they have
            reported none. Leaving them silent is what let the fraction read
            cleaner than the fleet. */}
        {noRecord > 0 && (
          <span className="font-normal text-muted-foreground">
            {noRecord} with no converge on record
          </span>
        )}
      </div>
    </Card>
  )
})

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

  // isPending, not isLoading. v5's isLoading is `isPending && isFetching`, and
  // the gap between them is not academic here: a query that is pending but not
  // fetching - the browser offline, so the fetch is paused - left isLoading
  // false with no data at all, and the branch below then fell through to
  // "no agents yet". An offline laptop told the operator their fleet was empty.
  const fleet = useQuery(agentsQuery())
  // isError matters here as much as the data: without it a failed summary fetch
  // renders every card as "not converged", which is a real fleet state and the
  // one an operator would go hunting drift over. The single-agent page has
  // always made this distinction; the fleet list quietly did not.
  const summary = useQuery(convergeSummaryQuery())
  const summaries = summary.data
  const summariesFailed = summary.isError
  // The commit the "behind config" filter compares against. Already in cache
  // wherever the source page or the dashboard has been open.
  const { data: gitSource } = useQuery(gitSourceQuery())
  const { enabled: patchEnabled } = usePatchFeature()

  const all = fleet.data ?? NO_AGENTS
  const status = filter.status
  const sourceSha = gitSource?.last_sha
  // Keyed on the filter's primitives rather than `filter`, which
  // fromSearchParams rebuilds every render. So the pass over the fleet runs when
  // the fleet, the settled query, the status or the source commit changes - not
  // on each keystroke ahead of the debounce, and not when only the summaries
  // polled - and the predicate is compiled once per pass rather than
  // re-normalising the query for every agent.
  const agents = useMemo(
    () => all.filter(compileFilter({ query: filter.query, status }, sourceSha)),
    [all, filter.query, status, sourceSha],
  )
  const hasFilter = filter.query !== '' || status !== 'all'
  const showToolbar = all.length > 0 || hasFilter

  // A fleet that never loaded and a poll that dropped are the same `isError`
  // and two different things to show.
  //
  // This page polls every ten seconds and is the one an operator leaves open on
  // a second monitor, so replacing a populated list with an error panel over one
  // failed request takes the fleet off their screen for a fault that has healed
  // by the next tick. List.tsx's ListBody makes the opposite call for the table
  // pages and says why the call belongs to the page: "a page that would rather
  // keep its rows can still say so by passing isError that accounts for the data
  // it has". What is not on offer is the third option, which is what this page
  // actually did - the rows were not gated on isError at all, so a failed poll
  // drew the error panel *and* the whole fleet underneath it, two contradictory
  // answers to "where are my agents" on one screen.
  const fleetFailed = fleet.isError && fleet.data === undefined
  const fleetStale = fleet.isError && fleet.data !== undefined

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
          // Gated on having an answer, not only on the filter: "0 of 0 shown"
          // above four skeletons is the page asserting an empty fleet it has
          // not been told about, and a link arriving with ?status=offline hit
          // that on every load.
          hasFilter && !fleet.isPending && !fleetFailed
            ? `${agents.length} of ${all.length} shown; every machine registered with the controlplane.`
            : 'every machine registered with the controlplane.'
        }
      />

      {/* The fleet snapshot summarises the list, so it sits with the header it
          summarises. It used to come fourth, below the flow diagram, the search
          box and the clear-filters link - a summary an operator reached after
          scrolling past the controls for the thing being summarised. */}
      {/* Gated on the summary read not having failed, as well as on it having
          answered. With stale counts still in the cache the card went on
          drawing a bar while every row beneath it said "convergence
          unavailable" - one outage described two ways, a paragraph apart. */}
      {!fleet.isPending && summaries && !summariesFailed && (
        <FleetConvergence agents={all} summaries={summaries} />
      )}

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

      {/* All three states go through the shared EmptyState. This page is cards
          rather than a table, so it cannot use ListEmpty's row wrapper - but it
          was hand-rolling the block inside it three times over, and the copies
          had already drifted into a different shape from the one every list page
          renders. `tone` is what keeps a failed fetch from reading like an empty
          fleet: an unreachable controlplane would otherwise say "no agents
          yet", which is the opposite of what happened.

          "controlplane", one word, because that is what ListError renders on
          the ten list pages either side of this one and what the console
          standard writes - this page said "control plane" and was the only list
          in the console describing the same outage with a different noun.

          One container and one exclusive branch rather than five sibling
          conditions. The order is the contract - pending, error, empty,
          no-matches, data - and the container is what carries aria-busy, which
          a set of siblings has nothing to hang on.

          The panels' Cards carry no horizontal padding of their own and do not
          need to: `Card`'s padding lives on CardContent, which an EmptyState
          does not use, so this page patched it locally with `px-6` - and that
          was the tell that it belonged in the primitive. `EmptyState` now
          carries its own gutter, so the local override is gone. (The omission
          was invisible until a render: `max-w-sm` hid it at any card wider than
          24rem, and at a 340px card the hint started 3px from the border.) */}
      <div aria-busy={fleet.isPending}>
        {/* Above the branch rather than inside the data arm, so it is still on
            screen when the filter is what emptied the list: the rows being
            stale is a fact about the fleet read, not about how many of them
            survived the filter. Quiet text and not a panel, and deliberately
            not a live region - §2 keeps announcements for the loading surface,
            and a poll that fails every ten seconds would otherwise interrupt a
            screen reader six times a minute. */}
        {fleetStale && (
          <p className="mb-3 text-ui text-muted-foreground">
            the last refresh failed; this is the fleet as the controlplane last reported it.
          </p>
        )}

        {fleet.isPending ? (
          <div className="space-y-3">
            {/* Card-shaped, at the cards' own height and gap, rather than
                ListLoading's table rows: this page is the one list in the
                console that is cards, and a skeleton that is not the shape of
                what replaces it is a layout shift on a page that polls - which
                is a click landing on the row below the one the operator aimed
                at. h-18 and not h-20: the card is one line of name over two
                lines of right-hand text inside py-3.5, which measures nearer
                72px than 80. Indexed keys are ListLoading's sanctioned
                exception - these four never reorder and never outlive the
                branch. */}
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} aria-hidden className="h-18 rounded-xl" />
            ))}
            {/* One announcement for the surface, not one per bar, which is what
                ListLoading does for the tables. */}
            <span role="status" className="sr-only">
              loading agents
            </span>
          </div>
        ) : fleetFailed ? (
          <Card className="py-16">
            <EmptyState
              tone="error"
              icon={ServerOff}
              title="could not load agents"
              hint="the request to the controlplane failed; it may be unreachable."
            />
            {/* The poll keeps asking every ten seconds on its own, but an
                operator who has just fixed the thing that was down should not
                have to sit out the interval to find out. Disabled and busy
                while a fetch is in flight, poll or click, so a second press
                cannot stack a second request behind the first. */}
            <div className="flex justify-center">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void fleet.refetch()}
                disabled={fleet.isFetching}
                aria-busy={fleet.isFetching}
              >
                <RefreshCw
                  aria-hidden
                  className={cn(fleet.isFetching && 'animate-spin motion-reduce:animate-none')}
                />
                {fleet.isFetching ? 'retrying…' : 'try again'}
              </Button>
            </div>
          </Card>
        ) : agents.length === 0 && !hasFilter ? (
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
        ) : agents.length === 0 ? (
          <Card className="py-16">
            <EmptyState
              icon={SearchX}
              title="no agents match your filters"
              hint={
                // "behind config" is the one filter that can select nothing for
                // a reason that is not the operator's filter at all: it needs
                // the commit the source has synced, and until the source read
                // answers - or if it fails - there is nothing to compare a host
                // against. Sending them to widen a filter that is working
                // correctly would be the page blaming them for its own missing
                // input. agent-filter.ts already refuses to guess here; this is
                // the same refusal said out loud.
                status === BEHIND_CONFIG && !gitSource?.last_sha
                  ? 'the commit the source has synced is not known yet, so no host can be read as behind it.'
                  : 'clear the search or widen the status filter to see the rest of the fleet.'
              }
            />
          </Card>
        ) : (
          <ul className="space-y-3">
            {agents.map((a) => (
              <li key={a.id}>
                <AgentCard
                  agent={a}
                  summary={summaries?.[a.id]}
                  summaryPending={summary.isPending}
                  summaryUnavailable={summariesFailed}
                  patch={patchEnabled}
                  refreshedAt={fleet.dataUpdatedAt}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
