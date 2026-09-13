import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, type LinkProps } from '@tanstack/react-router'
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
import type { AgentStatus, FleetEvent } from '@/lib/api/types'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/PageHeader'
import { EmptyState, ListLoading } from '@/components/List'
import { DateTooltip } from '@/components/DateTooltip'
import { ConvergeTimeline, type ConvergeMark } from '@/components/ConvergeTimeline'
import { Stat, StatBand } from '@/components/Stat'
import { usePatchFeature } from '@/features/patch/enabled'
import { toRow as toPatchRow, totals as patchTotals } from '@/features/patch/posture'
import { RunStatusBadge, StatusBadge } from '@/components/StatusBadge'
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
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// One tallied category: what a donut slice and its legend entry are made of.
type Row = { key: string; count: number }

// Tally items by a string key, returning rows sorted most-common first.
function countBy<T>(items: T[], key: (item: T) => string): Row[] {
  const counts = new Map<string, number>()

  for (const item of items) {
    const resolved = key(item)
    counts.set(resolved, (counts.get(resolved) ?? 0) + 1)
  }

  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count)
}

// The ramp has five steps, so a donut draws at most five slices.
const CHART_SLOTS = 5

// The bucket the tail folds into. Not a category any host reports, so it is
// spelled here once and recognised by both the fold and the palette.
const OTHER = 'other'

// Fold everything past the fifth-largest category into one `other` row.
//
// The slice colour used to be `--chart-((index % 5) + 1)`, so a fleet with six
// distinct os strings drew two slices in the same token and the legend was the
// only thing that could tell them apart - a chart that says two different
// things in one colour. Five is what the ramp can say, so the fifth slot says
// "everything else" explicitly rather than impersonating a sixth category.
// (The audit suggested keeping five named rows plus `other`; that is six
// slices for five tokens, which is the bug again one row further along.)
function foldTail(rows: Row[]): Row[] {
  if (rows.length <= CHART_SLOTS) return rows

  const head = rows.slice(0, CHART_SLOTS - 1)
  const tail = rows.slice(CHART_SLOTS - 1)
  return [...head, { key: OTHER, count: tail.reduce((sum, row) => sum + row.count, 0) }]
}

// Categorical ramp, assigned by entity rather than by rank.
//
// This was `chartVar(index)` over rows that countBy returns sorted
// most-common-first, described as "consistent by position" - which is precisely
// the property that was wrong, because position is not identity. The day
// `darwin` overtook `linux` the two slices swapped colours, and an operator who
// had learned "the orange one is linux" was misled by a chart whose shape had
// barely moved. Keyed off the sorted key *set* instead, a category keeps its
// colour while counts churn underneath it, and only changes when the fleet
// gains or loses a category - which is a change worth noticing.
//
// Semantic status colour still lives in StatusBadge; a breakdown whose
// dimension is a status passes its own `fill` (see byStatus below) rather than
// borrowing these categorical hues.
function slicePalette(rows: Row[]): Map<string, string> {
  const palette = new Map<string, string>()
  let slot = 0

  for (const key of rows.map((row) => row.key).sort()) {
    // `other` is not an entity, so it does not spend a hue: it is the tail
    // fold above, and reading as neutral is what says so.
    if (key === OTHER) {
      palette.set(key, 'var(--muted-foreground)')
      continue
    }
    palette.set(key, `var(--chart-${Math.min(slot, CHART_SLOTS - 1) + 1})`)
    slot += 1
  }

  return palette
}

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
        {/* CardTitle asChild, not a bare h2 carrying a copy of its classes.
            `font-heading text-base font-medium leading-snug` was CardTitle's
            own class string typed out again, so retuning the primitive left
            these three panels behind - and the panels around them now render
            their titles through the same primitive, so the page has one title
            style rather than two that happen to agree today. The h2 is still
            the point: these sit directly under the page title. */}
        <CardTitle asChild>
          <h2>{title}</h2>
        </CardTitle>
        {/* min-h-[1lh] rather than a paragraph holding a single literal space.
            The space was reserving a line so the three donuts in a band stay on
            one baseline when only some panels have a caption; what it also did
            was leave a non-empty paragraph in the accessibility tree for the
            panel that has none. The reserved height is a layout concern and
            belongs in the class, not in the text content. */}
        <p className="min-h-[1lh] text-ui text-muted-foreground">{description}</p>
      </div>
      <div className="px-5 pb-4">{children}</div>
    </div>
  )
}

// A donut breakdown, used for every distribution panel. Slices are coloured by
// category, with a wrapping legend beneath listing each one.
//
// `fill` overrides the categorical palette for a breakdown whose dimension
// already has a colour language of its own - the "by status" donut, whose three
// keys are the same online/offline/unreachable the StatusBadge in the agents
// table below encodes. Without it that donut painted "unreachable" whichever
// categorical hue its count rank happened to land on, so one screen said the
// same thing in two colour languages.
function PieBreakdown({
  title,
  description,
  rows,
  unit = 'agents',
  fill,
}: {
  title: string
  description?: ReactNode
  rows: Row[]
  unit?: string
  fill?: (key: string) => string
}) {
  // Nothing to look up here: with nameKey="key" the tooltip resolves each
  // slice's label from the row itself, and the colours come from the Cells
  // below rather than from ChartStyle. It stays because ChartContainer needs
  // one; it used to carry `{ count: { label: unit } }`, which nothing ever
  // read - the unit is on the tooltip's formatter now, where it renders.
  const config = {} satisfies ChartConfig

  const slices = foldTail(rows)
  const palette = slicePalette(slices)
  const colour = (key: string) => fill?.(key) ?? palette.get(key) ?? 'var(--muted-foreground)'

  return (
    <Panel title={title} description={description}>
      {slices.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">no data.</p>
      ) : (
        <div className="-mt-2">
          <ChartContainer config={config} className="mx-auto aspect-square max-h-44">
            <PieChart>
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    nameKey="key"
                    hideLabel
                    // A bare number in a tooltip is a number without a unit:
                    // "12" against a donut of hosts could be a percentage.
                    formatter={(value, name, item) => (
                      <>
                        <span
                          aria-hidden
                          className="size-2.5 shrink-0 rounded-[2px]"
                          style={{ backgroundColor: item.payload?.fill }}
                        />
                        <span className="text-muted-foreground">{name}</span>
                        <span className="ml-auto font-medium tabular-nums text-foreground">
                          {value} {unit}
                        </span>
                      </>
                    )}
                  />
                }
              />
              {/* stroke is named explicitly rather than left to recharts'
                  default: ChartContainer ships a rule turning stroke="#fff"
                  transparent, so the 2px separator this line asks for drew
                  nothing and adjacent slices abutted. `var(--card)` is also the
                  only correct answer here - the light ground is cream, not
                  white - and it follows the theme. innerRadius is a percentage
                  so the hole scales with the container instead of staying 45px
                  wide however small the panel gets. */}
              <Pie
                data={slices}
                dataKey="count"
                nameKey="key"
                innerRadius="60%"
                stroke="var(--card)"
                strokeWidth={2}
              >
                {slices.map((row) => (
                  <Cell key={row.key} fill={colour(row.key)} />
                ))}
              </Pie>
            </PieChart>
          </ChartContainer>
          <ul className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1.5 text-ui text-muted-foreground">
            {slices.map((row) => (
              <li key={row.key} className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: colour(row.key) }}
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

// The status donut's fills, matched to the tokens StatusBadge and StatusDot
// already use for these three words, so "unreachable" is amber on the chart and
// amber on the pill forty rows below. Offline is the muted foreground rather
// than a hue for the same reason it is there: desired state is persisted and
// re-issued on reconnect, so an offline host wants no attention.
const statusFill: Record<AgentStatus, string> = {
  online: 'var(--success)',
  offline: 'var(--muted-foreground)',
  unreachable: 'var(--warning)',
}

// How much a status wants an operator's attention, lowest first. Unreachable
// leads because it is the one agent state that means something is wrong and
// nobody has said so; offline is a host that said goodbye, and its desired
// state is re-issued on reconnect. Keyed by the full AgentStatus union so a
// status added to types.ts fails the build here rather than silently sorting to
// the top of the agents panel as `undefined`.
const SEVERITY: Record<AgentStatus, number> = {
  unreachable: 0,
  offline: 1,
  online: 2,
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
  // LinkProps['to'], not string: a typo'd route or a path that has since moved
  // compiled cleanly and failed at runtime, on the page every session starts
  // on. List.tsx already types its row links this way.
  to?: LinkProps['to']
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
        {/* asChild: CardTitle renders a div, so five panels and the four tables
            inside them had no accessible name and the landing page's heading
            outline stopped at the h1. The prop exists for exactly this. */}
        <CardTitle asChild>
          <h2>{title}</h2>
        </CardTitle>
        {(status || to) && (
          <CardAction className="flex items-center gap-2">
            {status}
            {to && (
              // Four of these links sit on one page, so the name carries the
              // panel it belongs to rather than four identical "view all"s.
              <Link
                to={to}
                aria-label={`view all ${title}`}
                className="focus-ring inline-flex items-center gap-1 rounded-sm text-ui text-muted-foreground hover:text-foreground"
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

// The run status mapping used to be a local three-branch function here, whose
// `else` swallowed any status added later into `error`. RunStatusBadge owns it
// now, keyed by the generated OrchestrationRunStatus union so a new status
// fails the build instead of rendering as the wrong colour - which is the whole
// reason that map was consolidated in the first place, and this was the copy it
// missed.

// Recent orchestration runs: the five newest, with their outcome.
function RecentRuns() {
  // isPending, not just data: `recent.length === 0` is true during the first
  // fetch, so this panel asserted "no runs yet." before flipping to rows - and
  // it mounts after the page-level loading gate clears, which made the flash
  // happen on every single load. Same rule the `error` slot exists for: a fetch
  // with no answer yet must not make a claim about emptiness.
  const { data: runs, isError, isPending } = useQuery(orchestrationRunsQuery())
  const recent = (runs ?? []).slice(0, 5)

  return (
    <SectionCard
      title="orchestration runs"
      to="/orchestration-runs"
      isEmpty={!isPending && recent.length === 0}
      empty="no runs yet."
      // A failed fetch would otherwise read as a fleet that has never run an
      // orchestration, which sends the operator looking in the wrong place.
      error={isError ? 'could not load orchestration runs.' : undefined}
    >
      <Table>
        <TableCaption className="sr-only">recent orchestration runs</TableCaption>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>run</TableHead>
            <TableHead>started</TableHead>
            <TableHead className="text-right">status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isPending ? (
            <ListLoading colSpan={3} />
          ) : (
            recent.map((run) => (
              <TableRow key={run.id}>
                <TableCell>
                  <Link
                    to="/orchestration-runs/$runId"
                    params={{ runId: run.id }}
                    className="focus-ring rounded-sm font-medium hover:underline"
                  >
                    {run.name}
                  </Link>
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <DateTooltip date={run.created_at} />
                </TableCell>
                <TableCell className="text-right">
                  <RunStatusBadge status={run.status} />
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </SectionCard>
  )
}

// Schedules: cron-triggered runs and orchestrations, with their last fire time.
function Schedules() {
  // isPending for the same reason the runs panel takes it: an in-flight fetch
  // has no answer about emptiness to give.
  const { data: schedules, isError, isPending } = useQuery(schedulesQuery())
  const recent = (schedules ?? []).slice(0, 5)

  return (
    <SectionCard
      title="schedules"
      to="/automation/schedules"
      isEmpty={!isPending && recent.length === 0}
      empty="no schedules yet."
      // Same trap as the runs panel: "no schedules yet" is a claim about the
      // config repo, and a dead controlplane must not be able to make it.
      error={isError ? 'could not load schedules.' : undefined}
    >
      <Table>
        <TableCaption className="sr-only">schedules</TableCaption>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>schedule</TableHead>
            <TableHead>cron</TableHead>
            <TableHead className="text-right">last run</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isPending ? (
            <ListLoading colSpan={3} />
          ) : (
            recent.map((schedule) => (
              <TableRow key={schedule.id}>
                <TableCell className="font-medium">{schedule.name}</TableCell>
                <TableCell>
                  <code className="text-ui text-muted-foreground">{schedule.cron}</code>
                </TableCell>
                <TableCell className="text-right text-muted-foreground">
                  {/* A cron that has never fired is the interesting case, so it
                      is spelled out rather than shown as an empty cell. */}
                  {schedule.last_run_at ? <DateTooltip date={schedule.last_run_at} /> : 'never'}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
    </SectionCard>
  )
}

const HISTORY_EVENTS = 500
const MAX_MARKS = 200
const TAIL_EVENTS = 6

type StreamState = 'connecting' | 'live' | 'lost'

// One SSE subscription for the whole page.
//
// The events tail and the converge timeline each opened a connection of their
// own, to `api.events.streamUrl` and to the same handler with `?history=500` -
// so every open dashboard tab held two long-lived connections to the
// controlplane and both then filtered the same frames client-side. Asking for
// history once also settles an asymmetry that gave the duplication away: only
// the converge panel replayed, so after a reload the timeline was full and the
// events tail directly beneath it was blank.
//
// Three stream states, not two. `connected` was a boolean, so a stream that
// opened and then dropped fell back to the same "connecting…" a page shows
// before it has ever connected - the one moment the badge exists to report was
// the one it could not express.
function useFleetEvents(history: number) {
  const [events, setEvents] = useState<FleetEvent[]>([])
  const [stream, setStream] = useState<StreamState>('connecting')

  useEffect(() => {
    // Deduped by event id, because a reconnect replays history: without this a
    // dropped connection would draw every converge in the backlog twice.
    const seen = new Set<string>()
    const source = new EventSource(api.events.historyUrl(history), { withCredentials: true })
    source.onopen = () => setStream('live')
    // EventSource reports the first failed connection through the same handler
    // as a dropped one, so "lost" only claims a drop once a frame has arrived.
    source.onerror = () => setStream((current) => (current === 'live' ? 'lost' : 'connecting'))
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as FleetEvent
        if (seen.has(event.id)) return
        seen.add(event.id)
        setEvents((current) => [...current, event].slice(-history))
      } catch {
        // Ignore keepalive comments and malformed frames.
      }
    }
    return () => source.close()
  }, [history])

  return { events, stream }
}

// The stream indicator, shared by both panels fed from the subscription above.
// `success` rather than the solid `default` pill: healthy is the outcome
// family's green everywhere else in the console, and a dropped stream is an
// error.
function StreamBadge({ stream }: { stream: StreamState }) {
  return (
    <Badge
      variant={stream === 'live' ? 'success' : stream === 'lost' ? 'error' : 'secondary'}
      className="gap-1.5"
    >
      <Activity aria-hidden className="size-3" />
      {stream === 'live' ? 'live' : stream === 'lost' ? 'stream lost' : 'connecting…'}
    </Badge>
  )
}

// A live tail of the most recent fleet events, off the page's one subscription.
function EventsFeed({ events, stream }: { events: FleetEvent[]; stream: StreamState }) {
  // Already in cache from the page around this component: the feed's agent
  // column carried raw uuids while the converge timeline on the same screen
  // named the same hosts, so two panels a hand's width apart disagreed about
  // what an agent is called.
  const { data: agents } = useQuery(agentsQuery())
  const names = useMemo(
    () => new Map((agents ?? []).map((agent) => [agent.id, agent.name])),
    [agents],
  )

  // Newest first. Sorted rather than reversed: the frames arrive oldest-first,
  // but a replayed backlog is ordered by the controlplane's storage and not
  // necessarily by the instant each event happened.
  const tail = useMemo(
    () => [...events].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, TAIL_EVENTS),
    [events],
  )

  return (
    <SectionCard
      title="events"
      to="/events"
      // Stream state as a badge, matching the events page's own indicator, so a
      // silent tail is distinguishable from a dropped connection.
      status={<StreamBadge stream={stream} />}
      isEmpty={tail.length === 0}
      empty={stream === 'lost' ? 'the event stream dropped.' : 'waiting for events…'}
    >
      <Table>
        <TableCaption className="sr-only">the most recent fleet events</TableCaption>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>time</TableHead>
            <TableHead>event</TableHead>
            <TableHead className="text-right">agent</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tail.map((event) => (
            <TableRow key={event.id}>
              {/* DateTooltip, like the runs, schedules and agents tables two
                  cards away. `toLocaleTimeString()` printed a bare clock time
                  with no date and nothing to hover for the absolute instant, so
                  an event from yesterday read as "8:04:11 AM" and looked like
                  it had happened this morning. */}
              <TableCell className="text-muted-foreground tabular-nums">
                <DateTooltip date={event.timestamp} />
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

// Fleet-wide converge activity from the events stream: each state/result event
// carries its converge report, so we replay recent history and lay every run out
// on a real time axis, one lane per agent.
//
// Cheap: no connection of its own and no extra fetches, just a projection of
// the page's subscription. Fleet-wide events carry no agent and are skipped - a
// converge always belongs to a host, and there is no lane to put an
// unattributed one in. Fast-path no-op converges carry no summary line and are
// skipped by the parser.
function ConvergeHistory({ events, stream }: { events: FleetEvent[]; stream: StreamState }) {
  // Already in cache from the page around this component, so this resolves ids
  // to hostnames without a second request.
  const { data: agents } = useQuery(agentsQuery())

  // An agent id down the side of a chart is not something an operator
  // recognises; fall back to the id only when the agent has since been removed.
  const marks = useMemo(() => {
    const names = new Map((agents ?? []).map((agent) => [agent.id, agent.name]))
    const collected: ConvergeMark[] = []

    for (const event of events) {
      if (event.category !== 'state' || event.name !== 'result') continue
      if (!event.agent_id) continue
      const report = typeof event.data?.result === 'string' ? event.data.result : ''
      const summary = parseConvergeSummary(report)
      if (!summary) continue
      collected.push({
        id: event.id,
        agent: names.get(event.agent_id) ?? event.agent_id,
        time: event.timestamp,
        changed: summary.changed,
        failed: summary.failed,
        skipped: summary.skipped,
        unchanged: summary.unchanged,
      })
    }

    collected.sort((a, b) => a.time.localeCompare(b.time))
    return collected.slice(-MAX_MARKS)
  }, [events, agents])

  return (
    <Card>
      {/* The header carries the stream indicator for the same reason the events
          tail does, and it is the reason this panel needed one at all: with no
          stream state, a connection that never opened left "waiting for converge
          activity…" on the screen forever, which is exactly what a healthy fleet
          that simply has not converged yet looks like. Two opposite situations,
          one sentence. */}
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle asChild>
          <h2>converge activity</h2>
        </CardTitle>
        <CardAction>
          <StreamBadge stream={stream} />
        </CardAction>
      </CardHeader>
      <CardContent>
        <ConvergeTimeline
          marks={marks}
          emptyMessage={
            stream === 'lost'
              ? 'the event stream dropped; converge activity is not being received.'
              : 'waiting for converge activity…'
          }
        />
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
  // the same complaint the stat tiles' own filters answer. Typed against the
  // route tree rather than `string`, so a destination that no longer exists is
  // a build failure and not a dead banner on the console's landing page.
  to?: LinkProps['to']
}) {
  return (
    <Link
      to={to}
      className="focus-ring flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive transition-colors hover:bg-destructive/10"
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
  // One subscription, shared by the events tail and the converge timeline; see
  // useFleetEvents. It lives here rather than in either panel so the page holds
  // a single connection to the controlplane however many panels read from it.
  const { events, stream } = useFleetEvents(HISTORY_EVENTS)

  const list = agents ?? []
  const total = list.length
  const online = list.filter((agent) => agent.status === 'online').length
  const offline = list.filter((agent) => agent.status === 'offline').length
  const unreachable = list.filter((agent) => agent.status === 'unreachable').length

  // Floor, not round: `Math.round` reported "100% online" for a fleet of 500
  // with two hosts down, directly underneath a banner saying two agents were
  // not reporting. The tile can only say 100 when the number is genuinely 100,
  // which is the same rule the rest of this file applies to zeroes.
  const healthPct = total ? Math.floor((online / total) * 100) : 0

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
  // Whether there is anything to compare against at all. Without it every
  // number below this line is a zero that means "we could not ask", and the
  // tile renders an em dash rather than a count (see the tile's own comment).
  const driftKnown = sourceSha != null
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

  // The eight hosts that want looking at, not the eight that are fine.
  //
  // This sorted on last_seen descending and took the first eight - but an
  // offline or unreachable host is by definition one whose last_seen is old, so
  // the machines the banner at the top of this page is shouting about were
  // structurally guaranteed never to appear. The only panel on the console's
  // landing page that names hosts could not name a broken one: the banner said
  // "2 of 40 agents not reporting" and every row below it was green.
  //
  // Severity first, recency within a rank, so the "last seen" column still
  // reads newest-first among equals and the eight rows are the eight an
  // operator would have gone looking for.
  const attention = [...list]
    .sort(
      (a, b) =>
        SEVERITY[a.status] - SEVERITY[b.status] || +new Date(b.last_seen) - +new Date(a.last_seen),
    )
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
        {/* And when there is no commit to compare against, the tile says so
            instead of counting.

            `isBehind` returns false with an undefined sourceSha, and the git
            source query swallows a failure to null - so a controlplane that
            could not answer, or a deployment with no git source configured at
            all, rendered "behind: 0" over "8 of 8 reporting a commit", which
            reads as "the whole fleet is current". That is the reassuring zero
            the comment above is written to prevent, arriving one level further
            up the data path. The link goes with it: the "behind config" filter
            matches nothing without a sourceSha either, so it would land the
            reader on an empty list with no explanation. */}
        <Stat
          label="behind config"
          value={driftKnown ? behind : '\u2014'}
          icon={<GitCommitHorizontal className="size-4" />}
          sub={
            !driftKnown
              ? 'no synced commit to compare against'
              : reportingSha === 0
                ? 'no host has reported a commit'
                : `${reportingSha} of ${total} reporting a commit`
          }
          alert={driftKnown && behind > 0}
          to={driftKnown ? '/agents' : undefined}
          search={driftKnown ? { status: BEHIND_CONFIG } : undefined}
        />
      </StatBand>

      <ConvergeHistory events={events} stream={stream} />

      <StatBand cols="lg:grid-cols-3">
        {/* The one breakdown on this page whose dimension is a status, so it
            takes the status tokens rather than the categorical ramp: online is
            the same green as its badge in the table below, unreachable the same
            amber. Painted by rank it could put "unreachable" in the green-ish
            slot, which is one screen speaking two colour languages about one
            concept. */}
        <PieBreakdown
          title="by status"
          rows={byStatus}
          fill={(key) => statusFill[key as AgentStatus] ?? 'var(--muted-foreground)'}
        />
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

      <SectionCard
        title="agents"
        to="/agents"
        isEmpty={attention.length === 0}
        empty="no agents yet."
      >
        <Table>
          <TableCaption className="sr-only">
            the agents most in need of attention, worst status first
          </TableCaption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>os / arch</TableHead>
              <TableHead>last seen</TableHead>
              <TableHead className="text-right">status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {attention.map((agent) => (
              <TableRow key={agent.id}>
                <TableCell>
                  <Link
                    to="/agents/$agentId"
                    params={{ agentId: agent.id }}
                    className="focus-ring rounded-sm font-medium hover:underline"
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

      <EventsFeed events={events} stream={stream} />
    </Page>
  )
}
