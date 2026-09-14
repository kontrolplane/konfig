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
  // isPending, not v5's isLoading. `isLoading` is `isPending && isFetching`, so
  // it is false for a first load that has no data and is not currently in
  // flight - a query React Query has paused because the browser is offline, or
  // one whose retry is waiting out its backoff. This page then fell straight
  // through to the `!agent` branch and told the operator their host "may have
  // been deregistered from the fleet" on the evidence of a request that had not
  // been sent yet, which is the same lie detail-failure.test.tsx exists to
  // prevent, arriving through the loading state instead of the error one.
  const { data: agent, isPending, isError } = useAgent()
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
  const thisAgent = {
    predicate: (query: Query) =>
      query.queryKey[0] === agentKeys.all[0] && query.queryKey.includes(agentId),
  }
  const fetching = useIsFetching(thisAgent) > 0

  const notApplied = summaries?.[agentId]?.not_applied ?? 0

  // Outside every branch below: it depends on the route param alone, so it can
  // be drawn before the agent arrives. It used to live inside the loaded case,
  // which meant the tab bar and the whole <Outlet /> under it popped into
  // existence together once the fetch landed.
  const nav = (
    <nav aria-label="agent sections" className="mb-6 border-b border-border">
      {/* flex-wrap: the bar is five tabs wide once the patch feature is on, which
          is ~435px of chrome, and it had no wrap and no scroll - so in a render
          at a 360px container "packages" and "settings" ran straight out past
          the page's own edge, unreachable. Wrapping rather than
          `overflow-x-auto`: a scroller with no visible affordance (and none at
          all until a pointer hovers it) hides two tabs behind a gesture, where a
          second row only costs 36px of height and every tab stays clickable. The
          active tab's 2px underline still lands on the nav's border for the last
          row, and a wrapped row above it reads as an underline under its own
          row, which is what it is. Nothing wraps at or above ~500px of content
          width, so the desktop bar is unchanged. */}
      <ul className="-mb-px flex flex-wrap gap-1">
        {/* each item is flex so the anchor fills its row and the active 2px
            underline lands on the nav's border, not a baseline above it. */}
        {visibleTabs.map((t) => (
          <li key={t.label} className="flex">
            <Link
              to={t.to}
              params={{ agentId }}
              activeOptions={{ exact: t.exact }}
              className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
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

  // pending → error → not-found, the order §1 of the console standard sets and
  // the order the three sentences below are only true in. They were written
  // error-first, which reads the same in v5 (the status is exactly one of
  // pending/error/success) but stops being obviously right the moment someone
  // adds a placeholder or a second query to the conjunction.
  if (isPending) {
    return (
      <DetailPage
        backTo="/agents"
        backLabel="agents"
        // Names the announcement, so a screen reader hears "loading agent"
        // rather than the bare "loading" every detail page used to say - on a
        // console where six surfaces poll, which surface is busy is the one fact
        // the announcement has to carry.
        subject="agent"
        loading
        title=""
        // aria-hidden on both placeholders: DetailPage's `loading` already owns
        // the single role="status" for this surface, and two grey bars are not
        // two things to read out.
        meta={[<Skeleton aria-hidden className="h-4 w-72" />]}
      >
        {nav}
        <Skeleton aria-hidden className="h-64 rounded-xl" />
      </DetailPage>
    )
  }

  // A failed request and a deregistered agent both leave `agent` undefined, and
  // this page only asked the second question - so an unreachable controlplane
  // told the operator their host "may have been deregistered", which is a
  // sentence that sends someone to re-enrol a machine that was never gone.
  //
  // backTo/backLabel because this card replaces the whole page, the back link
  // with it: without them the only way off a failed agent page is the browser's
  // back button, and an operator who arrived from a bookmark has nowhere to go.
  // DetailNotFound below has always offered the link; the two dead ends
  // differing on it was an accident of which was written first.
  if (isError)
    return (
      <DetailError backTo="/agents" backLabel="agents">
        could not load this agent
      </DetailError>
    )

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
          {/* whitespace-normal + break-words rather than `truncate`, and the
              whitespace-normal is what does the work: DetailPage's h1 is
              `truncate` (nowrap + overflow-hidden + ellipsis), so the name
              inherited nowrap from it and this span clipped a second time on its
              own. An agent's name is its hostname, and at a 360px container the
              render read "web-edge-07.eu-central-1.prod.in" - a host that does
              not exist, presented as the name of the page. §4: clipping data
              with nothing else to read it from is worse than wrapping it, and
              the full hostname is only elsewhere on this page when the agent
              reported a `hostname` fact *and* the operator is on the overview
              tab; on tasks, state, packages and settings this h1 is the only
              copy. The h1's height is not fixed, so wrapping inside it grows the
              row rather than overflowing the hidden box. */}
          <span className="min-w-0 break-words whitespace-normal">{agent.name}</span>
        </span>
      }
      badges={HEADER_FACTS.map((key) =>
        agent.facts?.[key] ? (
          // data-verbatim: index.css lowercases every [data-slot='badge'] as
          // chrome, and both halves of this chip are somebody else's data - an
          // operator's own fact keys and the values the host reported. A fleet
          // that labels its hosts `environment=PROD` was being shown
          // `environment=prod`, which is not a restyle of our voice but the
          // console misreporting a fact an operator selects profiles on.
          <Badge
            key={key}
            data-verbatim
            variant="secondary"
            // shape="block", the geometry §3 adds for a data-bearing chip - and
            // this is one: both halves belong to somebody else, an operator's
            // own fact key and whatever the host reported for it, so there is no
            // length this can be relied on to be. A `pill` is nowrap + w-fit, so
            // its box is max-content and it simply does not fit in a row it is
            // too wide for: rendered at 3x against a 296px row,
            // `environment=production-eu-central-1-frankfurt` hung 30px past the
            // edge, and under any overflow-hidden ancestor that is the end of the
            // value gone. block caps it at the row width (max-w-full) and wraps
            // it instead, left-aligned so a second line reads on from the first.
            shape="block"
            className="font-mono font-normal"
          >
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
            // aria-busy beside disabled, the pair §2 asks of any in-flight
            // control: disabled alone says the button cannot be pressed, not
            // why, so a screen reader reading it mid-refetch hears an
            // unavailable control rather than one that is already working.
            aria-busy={fetching}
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
