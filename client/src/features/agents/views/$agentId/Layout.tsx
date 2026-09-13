import { Link, Outlet } from '@tanstack/react-router'
import { useIsFetching, useQuery, useQueryClient, type Query } from '@tanstack/react-query'
import { Copy, RefreshCw } from 'lucide-react'
import { cn, copyToClipboard } from '@/lib/utils'
import { agentKeys, convergeSummaryQuery } from '@/features/agents/queries'
import { DateTooltip } from '@/components/DateTooltip'
import { DetailError, DetailNotFound, DetailPage } from '@/components/Detail'
import { StatusDot } from '@/components/StatusBadge'
import { AgentDryRunDialog } from '@/features/agents/components/AgentDryRunDialog'
import { ConvergeNowButton } from '@/features/agents/components/ConvergeNowButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { usePatchFeature } from '@/features/patch/enabled'
import { useAgent, useAgentId } from './agent'

// The operator-defined facts worth surfacing in the header for at-a-glance
// context on every tab; whichever are present are shown as chips.
const HEADER_FACTS = ['role', 'environment'] as const

const tabs = [
  { label: 'overview', to: '/agents/$agentId', exact: true },
  { label: 'tasks', to: '/agents/$agentId/tasks', exact: false },
  { label: 'state', to: '/agents/$agentId/state', exact: false },
  // Beside state, deliberately: one is what the host is told to hold, the other
  // is what it reported holding. Shown only where the patch feature is on - the
  // inventory behind it is collected for that feature and the read 404s without
  // it (see @/features/patch/enabled).
  { label: 'packages', to: '/agents/$agentId/packages', exact: false },
  { label: 'settings', to: '/agents/$agentId/settings', exact: false },
] as const

// Resources not in their desired state on this agent's last converge; shown as
// a red count on the state tab so drift or failures are visible from the nav.
export function Layout() {
  const agentId = useAgentId()
  const { data: agent, isLoading, isError } = useAgent()
  const { data: summaries } = useQuery(convergeSummaryQuery())
  const queryClient = useQueryClient()
  const { enabled: patchEnabled } = usePatchFeature()
  const visibleTabs = patchEnabled ? tabs : tabs.filter((t) => t.label !== 'packages')

  // Everything cached about this host and nothing else. Both halves of the
  // refresh button were fleet-wide before: `useIsFetching()` with no filter
  // counts every in-flight query in the console, and the tasks and state tabs
  // poll on a five-second timer - so the button spent most of its life disabled
  // on exactly the tabs where a manual refresh is worth having. The click was
  // the same mistake pointed the other way: `invalidateQueries()` with no key
  // refetches the whole cache, so reloading one agent re-fetched the fleet, the
  // orchestration runs and the patch inventory with it.
  //
  // The converge summary is in the set too, although it carries no agent id.
  // It is keyed ['agents', 'converge-summary'] for the whole fleet, so an
  // id-only predicate excluded it - and the summary is where the overview's
  // "converge" stat and the red not-applied count on the state tab come from,
  // which are the two numbers most likely to be the reason somebody pressed
  // refresh in the first place.
  const thisAgent = {
    predicate: (query: Query) =>
      query.queryKey[0] === agentKeys.all[0] &&
      (query.queryKey.includes(agentId) || query.queryKey[1] === 'converge-summary'),
  }
  const fetching = useIsFetching(thisAgent) > 0

  const notApplied = summaries?.[agentId]?.not_applied ?? 0

  // Outside every branch below: it depends on the route param alone, so it can
  // be drawn before the agent arrives. It used to live inside the loaded case,
  // which meant the tab bar and the whole <Outlet /> under it popped into
  // existence together once the fetch landed.
  const nav = (
    <nav aria-label="agent sections" className="mb-6 border-b border-border">
      <ul className="-mb-px flex gap-1">
        {/* each item is flex so the anchor fills its row and the active 2px
            underline lands on the nav's border, not a baseline above it. */}
        {visibleTabs.map((t) => (
          <li key={t.label} className="flex">
            <Link
              to={t.to}
              params={{ agentId }}
              activeOptions={{ exact: t.exact }}
              // focus-ring, like every other interactive element in the
              // console: these links carried no ring of their own, so tabbing
              // out of the header and into the nav visibly changed ring weight
              // and fell back to the UA outline.
              className="focus-ring inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
              activeProps={{
                className: 'border-foreground font-medium text-foreground',
                'aria-current': 'page',
              }}
            >
              {t.label}
              {t.label === 'state' && notApplied > 0 && (
                <span className="rounded-full bg-destructive/10 px-1.5 text-ui font-medium tabular-nums text-destructive">
                  {notApplied}
                  {/* The red pill alone reads as a bare number out of
                      context, so spell out what it counts. */}
                  <span className="sr-only"> resources not applied</span>
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  )

  // A failed request and a deregistered agent both leave `agent` undefined, and
  // this page only asked the second question - so an unreachable controlplane
  // told the operator their host "may have been deregistered", which is a
  // sentence that sends someone to re-enrol a machine that was never gone.
  if (isError) return <DetailError>could not load this agent</DetailError>

  if (isLoading) {
    return (
      <DetailPage
        backTo="/agents"
        backLabel="agents"
        loading
        title=""
        meta={[<Skeleton className="h-4 w-72" />]}
      >
        {nav}
        <Skeleton className="h-64 rounded-xl" />
      </DetailPage>
    )
  }

  if (!agent)
    return (
      <DetailNotFound
        backTo="/agents"
        backLabel="agents"
        hint="it may have been deregistered from the fleet."
      >
        agent not found
      </DetailNotFound>
    )

  return (
    // The back link, title row and dot-separated meta strip below used to be
    // hand-copied here, which made this the only detail surface in the console
    // not sharing the chrome every other one uses - so it drifted on its own.
    <DetailPage
      backTo="/agents"
      backLabel="agents"
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          {/* Leads the name here for the same reason it does in the list, so an
              operator arriving from a card sees liveness in the same place. */}
          <StatusDot status={agent.status} />
          {/* data-verbatim: DetailPage renders `title` inside an h1, and
              index.css lowercases h1 as a brand-voice decision about the
              console's own words. A hostname is not one of the console's words -
              so a host named WEB-01 read as `web-01` here while the fleet card
              one click away showed it verbatim, the same machine spelled two
              ways. */}
          <span data-verbatim className="min-w-0 truncate">
            {agent.name}
          </span>
        </span>
      }
      badges={HEADER_FACTS.map((key) =>
        agent.facts?.[key] ? (
          // Same rule, same reason: `[data-slot='badge']` is lowercased, and
          // the value here is an operator's own fact, so `environment=Production`
          // was being reported as `environment=production`.
          <Badge key={key} data-verbatim variant="secondary" className="font-mono font-normal">
            {key}={agent.facts[key]}
          </Badge>
        ) : null,
      )}
      actions={
        <>
          <AgentDryRunDialog agentId={agentId} />
          {/* Beside the dry run, so preview then apply is one sequence in one
              place rather than a preview here and an apply on the CLI. */}
          <ConvergeNowButton agentId={agentId} label={agent.name} />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="refresh"
            disabled={fetching}
            onClick={() => queryClient.invalidateQueries(thisAgent)}
          >
            <RefreshCw
              aria-hidden
              // An operator who asked the system for less motion did not ask for
              // less of it only where it is cheap to remove.
              className={cn('size-4', fetching && 'animate-spin motion-reduce:animate-none')}
            />
          </Button>
        </>
      }
      meta={[
        <button
          type="button"
          onClick={() => copyToClipboard(agent.id, 'agent id copied')}
          className="focus-ring inline-flex items-center gap-1.5 rounded-sm align-middle hover:text-foreground"
        >
          <code className="text-ui">{agent.id}</code>
          <Copy aria-hidden className="size-3 shrink-0" />
          {/* The id itself is the button's visible label, so name the action
              for screen readers that would otherwise just hear the id. */}
          <span className="sr-only">copy agent id</span>
        </button>,
        <>
          last seen <DateTooltip date={agent.last_seen} />
        </>,
      ]}
    >
      {nav}
      <Outlet />
    </DetailPage>
  )
}
