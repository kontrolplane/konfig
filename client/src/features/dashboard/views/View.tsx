import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Cell, Pie, PieChart } from 'recharts'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CircleOff,
  GitCommitHorizontal,
  Server,
} from 'lucide-react'
import { agentsQuery, latestStateTasksQuery } from '@/features/agents/queries'
import { BEHIND_CONFIG, isBehind, NOT_REPORTING } from '@/features/agents/agent-filter'
import { gitSourceQuery } from '@/features/files/queries'
import { parseConvergeSummary } from '@/features/agents/converge'
import { orchestrationRunsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { api } from '@/lib/api'
import type { FleetEvent, OrchestrationRun } from '@/lib/api/types'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/PageHeader'
import { EmptyState } from '@/components/List'
import { DateTooltip } from '@/components/DateTooltip'
import { ConvergeTimeline, type ConvergeMark } from '@/components/ConvergeTimeline'
import { Stat, StatBand } from '@/components/Stat'
import { usePatchFeature } from '@/features/patch/enabled'
import { toRow as toPatchRow, totals as patchTotals } from '@/features/patch/posture'
import { StatusBadge } from '@/components/StatusBadge'
import { BuildSkewBanner } from '@/features/settings/components/BuildVersions'
import { Badge } from '@/components/ui/badge'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// Tally items by a string key, returning rows sorted most-common first.
function countBy<T>(items: T[], key: (item: T) => string): { key: string; count: number }[] {
  const counts = new Map<string, number>()

  for (const item of items) {
    const resolved = key(item)
    counts.set(resolved, (counts.get(resolved) ?? 0) + 1)
  }

  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
}

// Categorical ramp: charts cycle the five --chart-* tokens so a slice's colour
// is consistent by position across every breakdown. Semantic status colour
// still lives in StatusBadge. A fleet with more than five distinct os strings
// repeats colours, so the legend beneath each donut, not the colour, is what
// identifies a slice.
const chartVar = (index: number) => `var(--chart-${(index % 5) + 1})`

// AttachedRow joins its cells into one connected surface: a single Card outline
// wrapping a hairline grid (gap-px over bg-border), so a row reads as one panel
// split into cells rather than floating cards.
// A chart cell for use inside an AttachedRow: title, optional caption, and body.
function Panel({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex flex-col bg-card">
      <div className="px-5 pb-2 pt-4">
        {/* h2: these panels sit directly under the page title, and the card
            titles around them render as divs, so nothing claims a level in
            between. */}
        <h2 className="font-heading text-base font-medium leading-snug">{title}</h2>
        <p className="text-ui text-muted-foreground">{description ?? ' '}</p>
      </div>
      <div className="px-5 pb-4">{children}</div>
    </div>
  )
}

// A donut breakdown, used for every distribution panel. Slices are coloured by
// position via chartVar, with a wrapping legend beneath listing each category.
function PieBreakdown({
  title,
  description,
  rows,
  unit = 'agents',
}: {
  title: string
  description?: ReactNode
  rows: { key: string; count: number }[]
  unit?: string
}) {
  const config = { count: { label: unit } } satisfies ChartConfig

  return (
    <Panel title={title} description={description}>
      {rows.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">no data.</p>
      ) : (
        <div className="-mt-2">
          <ChartContainer config={config} className="mx-auto aspect-square max-h-44">
            <PieChart>
              <ChartTooltip content={<ChartTooltipContent nameKey="key" hideLabel />} />
              <Pie data={rows} dataKey="count" nameKey="key" innerRadius={45} strokeWidth={2}>
                {rows.map((row, index) => (
                  <Cell key={row.key} fill={chartVar(index)} />
                ))}
              </Pie>
            </PieChart>
          </ChartContainer>
          <ul className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1.5 text-ui text-muted-foreground">
            {rows.map((row, index) => (
              <li key={row.key} className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: chartVar(index) }}
                />
                <span className="min-w-0 break-words">{row.key}</span>
                <span className="tabular-nums text-foreground">{row.count}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  )
}

// A dashboard card with a titled header and an optional "view all" link, wrapping
// a compact table. Shared by every panel on the page. `status` sits left of the
// link for panels that have live state to report (the events tail).
//
// `error` is a slot of its own rather than another string through `empty`,
// because those two were funnelled through one muted line: "could not load
// orchestration runs." and "no runs yet." rendered identically, so a dead
// controlplane was indistinguishable from a fleet that has never run anything -
// and the two send an operator to opposite places. It wins over `isEmpty`: a
// fetch that failed has no answer about emptiness to give.
function SectionCard({
  title,
  to,
  status,
  empty,
  isEmpty,
  error,
  children,
}: {
  title: string
  to?: string
  status?: ReactNode
  empty: ReactNode
  isEmpty: boolean
  error?: ReactNode
  children: ReactNode
}) {
  const quiet = error != null || isEmpty

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>{title}</CardTitle>
        {(status || to) && (
          <CardAction className="flex items-center gap-2">
            {status}
            {to && (
              // Four of these links sit on one page, so the name carries the
              // panel it belongs to rather than four identical "view all"s.
              <Link
                to={to}
                aria-label={`view all ${title}`}
                className="inline-flex items-center gap-1 text-ui text-muted-foreground hover:text-foreground"
              >
                view all
                <ArrowRight aria-hidden className="size-3" />
              </Link>
            )}
          </CardAction>
        )}
      </CardHeader>
      <CardContent className={cn(quiet ? 'py-6 text-sm' : 'px-0')}>
        {error != null ? (
          <p className="flex items-center gap-2 text-destructive">
            <AlertTriangle aria-hidden className="size-4 shrink-0" />
            {error}
          </p>
        ) : isEmpty ? (
          <span className="text-muted-foreground">{empty}</span>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  )
}

// The same mapping the runs list and a run's detail page use. It was
// default/secondary/destructive here, so a succeeded run read as a solid primary
// pill on the dashboard and a green success badge two clicks away - the one place
// an operator compares fleet state at a glance was the one place the colour
// language differed.
function runStatusVariant(status: OrchestrationRun['status']): 'success' | 'info' | 'error' {
  if (status === 'succeeded') return 'success'
  if (status === 'running') return 'info'
  return 'error'
}

// Recent orchestration runs: the five newest, with their outcome.
function RecentRuns() {
  const { data: runs, isError } = useQuery(orchestrationRunsQuery())
  const recent = (runs ?? []).slice(0, 5)

  return (
    <SectionCard
      title="orchestration runs"
      to="/orchestration-runs"
      isEmpty={recent.length === 0}
      empty="no runs yet."
      // A failed fetch would otherwise read as a fleet that has never run an
      // orchestration, which sends the operator looking in the wrong place.
      error={isError ? 'could not load orchestration runs.' : undefined}
    >
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>run</TableHead>
            <TableHead>started</TableHead>
            <TableHead className="text-right">status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {recent.map((run) => (
            <TableRow key={run.id}>
              <TableCell>
                <Link
                  to="/orchestration-runs/$runId"
                  params={{ runId: run.id }}
                  className="font-medium hover:underline"
                >
                  {run.name}
                </Link>
              </TableCell>
              <TableCell className="text-muted-foreground">
                <DateTooltip date={run.created_at} />
              </TableCell>
              <TableCell className="text-right">
                <Badge variant={runStatusVariant(run.status)}>{run.status}</Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SectionCard>
  )
}

// Schedules: cron-triggered runs and orchestrations, with their last fire time.
function Schedules() {
  const { data: schedules, isError } = useQuery(schedulesQuery())
  const recent = (schedules ?? []).slice(0, 5)

  return (
    <SectionCard
      title="schedules"
      to="/automation/schedules"
      isEmpty={recent.length === 0}
      empty="no schedules yet."
      // Same trap as the runs panel: "no schedules yet" is a claim about the
      // config repo, and a dead controlplane must not be able to make it.
      error={isError ? 'could not load schedules.' : undefined}
    >
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>schedule</TableHead>
            <TableHead>cron</TableHead>
            <TableHead className="text-right">last run</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {recent.map((schedule) => (
            <TableRow key={schedule.id}>
              <TableCell className="font-medium">{schedule.name}</TableCell>
              <TableCell>
                <code className="text-ui text-muted-foreground">{schedule.cron}</code>
              </TableCell>
              <TableCell className="text-right text-muted-foreground">
                {/* A cron that has never fired is the interesting case, so it is
                    spelled out rather than shown as an empty cell. */}
                {schedule.last_run_at ? <DateTooltip date={schedule.last_run_at} /> : 'never'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SectionCard>
  )
}

// A live tail of the most recent fleet events, subscribing to the same SSE stream
// as the events page but keeping only the last few for an at-a-glance feed.
function EventsFeed() {
  const [events, setEvents] = useState<FleetEvent[]>([])
  // Three states, not two. `connected` was a boolean, so a stream that opened
  // and then dropped fell back to the same "connecting…" a page shows before it
  // has ever connected - the one moment the badge exists to report was the one
  // it could not express.
  const [stream, setStream] = useState<'connecting' | 'live' | 'lost'>('connecting')
  // Already in cache from the page around this component: the feed's agent
  // column carried raw uuids while the converge timeline on the same screen
  // named the same hosts, so two panels a hand's width apart disagreed about
  // what an agent is called.
  const { data: agents } = useQuery(agentsQuery())
  const names = useMemo(
    () => new Map((agents ?? []).map((agent) => [agent.id, agent.name])),
    [agents],
  )

  useEffect(() => {
    const source = new EventSource(api.events.streamUrl, { withCredentials: true })
    source.onopen = () => setStream('live')
    // EventSource reports the first failed connection through the same handler
    // as a dropped one, so "lost" only claims a drop once a frame has arrived.
    source.onerror = () => setStream((current) => (current === 'live' ? 'lost' : 'connecting'))
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as FleetEvent
        setEvents((current) => [event, ...current].slice(0, 6))
      } catch {
        // Ignore keepalive comments and malformed frames.
      }
    }
    return () => source.close()
  }, [])

  return (
    <SectionCard
      title="events"
      to="/events"
      // Stream state as a badge, matching the events page's own indicator, so a
      // silent tail is distinguishable from a dropped connection. `success`
      // rather than the solid `default` pill: healthy is the outcome family's
      // green everywhere else in the console, and a dropped stream is an error.
      status={
        <Badge
          variant={stream === 'live' ? 'success' : stream === 'lost' ? 'error' : 'secondary'}
          className="gap-1.5"
        >
          <Activity aria-hidden className="size-3" />
          {stream === 'live' ? 'live' : stream === 'lost' ? 'stream lost' : 'connecting…'}
        </Badge>
      }
      isEmpty={events.length === 0}
      empty="waiting for events…"
    >
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>time</TableHead>
            <TableHead>event</TableHead>
            <TableHead className="text-right">agent</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.map((event) => (
            <TableRow key={event.id}>
              <TableCell className="text-muted-foreground tabular-nums">
                {new Date(event.timestamp).toLocaleTimeString()}
              </TableCell>
              <TableCell>
                <Badge variant="secondary">
                  {event.category}.{event.name}
                </Badge>
              </TableCell>
              {/* Fleet-wide events carry no agent, and under a column header a
                  blank cell reads as a rendering fault. An id is only shown for
                  an agent that has since been deregistered, which is the one
                  case there is no name left to print. */}
              <TableCell className="text-right text-muted-foreground">
                {event.agent_id ? (names.get(event.agent_id) ?? event.agent_id) : '-'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SectionCard>
  )
}

const HISTORY_EVENTS = 500
const MAX_MARKS = 200

// Fleet-wide converge activity from the events stream: each state/result event
// carries its converge report, so we replay recent history and lay every run out
// on a real time axis, one lane per agent.
//
// Cheap: one SSE connection, no extra fetches. Deduped by event id so a stream
// reconnect (which replays history) does not double-count. Fleet-wide events
// carry no agent and are skipped - a converge always belongs to a host, and
// there is no lane to put an unattributed one in. Fast-path no-op converges
// carry no summary line and are skipped by the parser.
function ConvergeHistory() {
  const [marks, setMarks] = useState<ConvergeMark[]>([])
  // Already in cache from the page around this component, so this resolves ids
  // to hostnames without a second request.
  const { data: agents } = useQuery(agentsQuery())

  useEffect(() => {
    const seen = new Set<string>()
    const collected: ConvergeMark[] = []
    const source = new EventSource(api.events.historyUrl(HISTORY_EVENTS), { withCredentials: true })
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as FleetEvent
        if (event.category !== 'state' || event.name !== 'result') return
        if (!event.agent_id || seen.has(event.id)) return
        const report = typeof event.data?.result === 'string' ? event.data.result : ''
        const summary = parseConvergeSummary(report)
        if (!summary) return
        seen.add(event.id)
        collected.push({
          id: event.id,
          agent: event.agent_id,
          time: event.timestamp,
          changed: summary.changed,
          failed: summary.failed,
          skipped: summary.skipped,
          unchanged: summary.unchanged,
        })
        collected.sort((a, b) => a.time.localeCompare(b.time))
        setMarks(collected.slice(-MAX_MARKS))
      } catch {
        // Ignore keepalive comments and malformed frames.
      }
    }
    return () => source.close()
  }, [])

  // An agent id down the side of a chart is not something an operator
  // recognises; fall back to the id only when the agent has since been removed.
  const named = useMemo(() => {
    const names = new Map((agents ?? []).map((agent) => [agent.id, agent.name]))
    return marks.map((mark) => ({ ...mark, agent: names.get(mark.agent) ?? mark.agent }))
  }, [marks, agents])

  return (
    <Card>
      <CardHeader>
        <CardTitle>converge activity</CardTitle>
      </CardHeader>
      <CardContent>
        <ConvergeTimeline marks={named} emptyMessage="waiting for converge activity…" />
      </CardContent>
    </Card>
  )
}

// Every branch of the page (loading, unreachable, empty, populated) renders
// through here so the one h1 and the spacing below it never shift as the fleet
// data arrives.
function Page({ children }: { children: ReactNode }) {
  return (
    <div>
      <PageHeader title="dashboard" description="an overview of your agent fleet and its health." />
      {/* Renders nothing unless the console and the controlplane both named a
          version and the two disagree, which is what keeps it from becoming
          furniture on the page an operator sees most. */}
      <BuildSkewBanner />
      <div className="space-y-6">{children}</div>
    </div>
  )
}

// A fleet alarm that doubles as the jump to the agents list: the operator's next
// question after a bad number is always "which machines?".
function AlertBanner({
  headline,
  detail,
  to = '/agents',
}: {
  headline: ReactNode
  detail: string
  // Where the banner sends the reader. A banner that counts something and lands
  // on a page that does not show it makes them find it again by hand, which is
  // the same complaint the stat tiles' own filters answer.
  to?: string
}) {
  return (
    <Link
      to={to}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive transition-colors hover:bg-destructive/10"
    >
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      <span className="font-medium">{headline}</span>
      {/* Not /70: the detail carries the explanatory half of the message, and at
          70% over bg-destructive/5 it was the lowest-contrast text on the page.
          Weight, not opacity, is what separates it from the headline. */}
      <span className="font-normal text-destructive/90">{detail}</span>
      <ArrowRight aria-hidden className="ml-auto size-4 shrink-0" />
    </Link>
  )
}

// View is the dashboard. Fleet convergence is keyed off each agent's latest
// converge (state) task.
// Patch posture is read from the facts these agents already carry rather than
// from a request of its own, and through the patch feature's own functions, so
// "security updates" means the same thing here as it does there. Every tile and
// banner below links to /patch, so they follow the feature's switch: a
// deployment that never turned it on has no page for them to lead to.
//
// A dead controlplane returns no agents, which is indistinguishable from an
// empty fleet, and "no agents yet" would send the operator off to check
// enrolment instead of the controlplane.
export function View() {
  const { data: agents, isLoading, isError } = useQuery(agentsQuery())
  const { data: stateTasks } = useQuery(latestStateTasksQuery())
  const { data: gitSource } = useQuery(gitSourceQuery())
  const { enabled: patchEnabled } = usePatchFeature()

  const list = agents ?? []
  const total = list.length
  const online = list.filter((agent) => agent.status === 'online').length
  const offline = list.filter((agent) => agent.status === 'offline').length
  const unreachable = list.filter((agent) => agent.status === 'unreachable').length

  const healthPct = total ? Math.round((online / total) * 100) : 0

  // Only the failures are counted now. converged, converging and never-converged
  // were three more tiles making a distribution the converge timeline already
  // draws over time and the agents table gives per host; this is the one an
  // operator has to do something about.
  const stateByAgent = new Map((stateTasks ?? []).map((task) => [task.agent_id, task.status]))
  const convergeFailed = list.filter((agent) => stateByAgent.get(agent.id) === 'failed').length

  // Drift against the synced commit. Counted over the hosts that have reported
  // one at all, so the tile can say what its number covers: a fleet where half
  // the agents predate the column would otherwise show a confident 0.
  const sourceSha = gitSource?.last_sha
  const reportingSha = list.filter((agent) => agent.converged_sha).length
  const behind = list.filter((agent) => isBehind(agent, sourceSha)).length

  // Only the banner reads these now. `anyReported` guarded a band of tiles that
  // would otherwise show a fleet-wide zero across hosts that had never reported
  // a posture; the banner needs no such guard, because it renders only when the
  // count is above zero and a host that has said nothing cannot raise it.
  const patchRows = list.map(toPatchRow)
  const patch = patchTotals(patchRows)

  const byStatus = countBy(list, (agent) => agent.status)
  const byOperatingSystem = countBy(list, (agent) => agent.facts?.os || 'unknown')
  const byArchitecture = countBy(list, (agent) => agent.facts?.arch || 'unknown')

  const recent = [...list]
    .sort((a, b) => +new Date(b.last_seen) - +new Date(a.last_seen))
    .slice(0, 8)

  if (isLoading) {
    // The silhouette of the loaded page, in order: the stat band, the converge
    // timeline, the three-up breakdown band, the agents table, the runs and
    // schedules pair, and the events tail. It used to be one bar, a three-up
    // row and another bar - about a third of the real height, so the page grew
    // by several screens under the operator's cursor the moment data landed.
    return (
      <Page>
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
        <Skeleton className="h-60 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
        <div className="grid gap-4 lg:grid-cols-2">
          {Array.from({ length: 2 }).map((_, i) => (
            <Skeleton key={i} className="h-60 rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-60 rounded-xl" />
      </Page>
    )
  }

  // Both of these were a second empty-state design of their own (a p-3 circle
  // around a size-6 icon) sitting a click away from the shared one every list
  // page renders. Same block now, with `tone` carrying the difference between
  // "there is nothing here" and "we could not ask".
  if (isError) {
    return (
      <Page>
        <Card className="py-16">
          <EmptyState
            tone="error"
            icon={AlertTriangle}
            title="could not load the fleet"
            hint="the controlplane request failed; the dashboard fills in once it answers."
          />
        </Card>
      </Page>
    )
  }

  if (total === 0) {
    return (
      <Page>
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
      </Page>
    )
  }

  return (
    <Page>
      {offline + unreachable > 0 && (
        <AlertBanner
          headline={
            <>
              {offline + unreachable} of {total} {total === 1 ? 'agent' : 'agents'} not reporting
            </>
          }
          detail="offline or unreachable."
        />
      )}

      {/* Security only. Pending updates and a waiting reboot are on the patch
          page and in the band below; a banner for each would be three banners
          nobody reads, and the one that has to interrupt is the one with a known
          exploit behind it. */}
      {patchEnabled && patch.security > 0 && (
        <AlertBanner
          to="/patch"
          headline={
            <>
              {patch.security} of {total} {total === 1 ? 'agent has' : 'agents have'} security
              updates pending
            </>
          }
          detail={`${patch.securityPackages} waiting in total.`}
        />
      )}

      {convergeFailed > 0 && (
        <AlertBanner
          headline={
            <>
              {convergeFailed} of {total} {total === 1 ? 'agent' : 'agents'} failed to converge
            </>
          }
          detail="last converge errored."
        />
      )}

      {/* One band, four numbers: how big the fleet is, and the three things that
          are wrong with it.

          There were fifteen tiles here across four bands, and they said the same
          things more than once. online/offline/unreachable is the "by status"
          donut below in another form; the operating systems and architectures
          counts are printed again as the captions of their own donuts; fleet
          health is online divided by total, which the first band already showed;
          and converged/converging/never-converged is a distribution the converge
          timeline draws over time and the agents table gives per host.

          What is left is what an operator does something about. Every tile
          carries the filter for its own number, so the count and the list behind
          it can never disagree - the reason "not reporting" exists as a filter at
          all is that this tile counts offline and unreachable together and had
          nowhere honest to link. The detail that was dropped is not gone, it is
          on /agents and /patch, one click away and better presented there. */}
      <StatBand cols="grid-cols-2 sm:grid-cols-4">
        <Stat
          label="agents"
          value={total}
          icon={<Server className="size-4" />}
          sub={`${healthPct}% online`}
          to="/agents"
        />
        <Stat
          label="not reporting"
          value={offline + unreachable}
          icon={<CircleOff className="size-4" />}
          sub="offline or unreachable"
          alert={offline + unreachable > 0}
          to="/agents"
          search={{ status: NOT_REPORTING }}
        />
        {/* No link, unlike its neighbours: the agents filter has a status
            dimension but no converge one, so the only destination available is
            the unfiltered fleet - which is exactly the "count something, then
            make the reader filter it again by hand" this band exists to avoid.
            It earns a `to` the day agent-filter can express "failed to
            converge". */}
        <Stat
          label="converge failures"
          value={convergeFailed}
          icon={<AlertTriangle className="size-4" />}
          sub="last converge errored"
          alert={convergeFailed > 0}
        />
        {/* The fourth number is drift, not security.

            Security exposure already interrupts this page with a banner the
            moment it is non-zero, and has a nav entry of its own - so a tile for
            it reads 0 on a healthy fleet and repeats a banner on an unhealthy
            one. The same is true of "not reporting", which is bannered above,
            but that one is at least the fleet's headline liveness number.

            Nothing anywhere says how much of the fleet is actually running the
            configuration that was pushed. The comparison exists only per agent,
            on the state tab, and it is the question this product is for: you
            merged a change, is it out there. The sub line reports coverage
            rather than leaving a bare zero to be read as "all current" - a host
            that has never said which commit it converged from is neither behind
            nor current, and is counted in neither. */}
        <Stat
          label="behind config"
          value={behind}
          icon={<GitCommitHorizontal className="size-4" />}
          sub={
            reportingSha === 0
              ? 'no host has reported a commit'
              : `${reportingSha} of ${total} reporting a commit`
          }
          alert={behind > 0}
          to="/agents"
          search={{ status: BEHIND_CONFIG }}
        />
      </StatBand>

      <ConvergeHistory />

      <StatBand cols="lg:grid-cols-3">
        <PieBreakdown title="by status" rows={byStatus} />
        <PieBreakdown
          title="operating systems"
          description={`${byOperatingSystem.length} ${byOperatingSystem.length === 1 ? 'os' : 'systems'} in the fleet`}
          rows={byOperatingSystem}
        />
        <PieBreakdown
          title="architectures"
          description={`${byArchitecture.length} ${byArchitecture.length === 1 ? 'architecture' : 'architectures'}`}
          rows={byArchitecture}
        />
      </StatBand>

      <SectionCard title="agents" to="/agents" isEmpty={recent.length === 0} empty="no agents yet.">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>os / arch</TableHead>
              <TableHead>last seen</TableHead>
              <TableHead className="text-right">status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {recent.map((agent) => (
              <TableRow key={agent.id}>
                <TableCell>
                  <Link
                    to="/agents/$agentId"
                    params={{ agentId: agent.id }}
                    className="font-medium hover:underline"
                  >
                    {agent.name}
                  </Link>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  {agent.facts?.os && agent.facts?.arch
                    ? `${agent.facts.os} / ${agent.facts.arch}`
                    : '-'}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <DateTooltip date={agent.last_seen} />
                </TableCell>
                <TableCell className="text-right">
                  <StatusBadge status={agent.status} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </SectionCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <RecentRuns />
        <Schedules />
      </div>

      <EventsFeed />
    </Page>
  )
}
