import { useEffect, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { CartesianGrid, Cell, Line, LineChart, Pie, PieChart, XAxis, YAxis } from 'recharts'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  CircleHelp,
  CircleOff,
  Cpu,
  MonitorCog,
  Package,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
} from 'lucide-react'
import { agentsQuery, latestStateTasksQuery } from '@/features/agents/queries'
import { orchestrationRunsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { api } from '@/lib/api'
import type { FleetEvent, OrchestrationRun } from '@/lib/api/types'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/PageHeader'
import { DateTooltip } from '@/components/DateTooltip'
import { Stat, StatBand } from '@/components/Stat'
import { usePatchFeature } from '@/features/patch/enabled'
import { anyReported, toRow as toPatchRow, totals as patchTotals } from '@/features/patch/posture'
import { StatusBadge } from '@/components/StatusBadge'
import { BuildSkewBanner } from '@/features/settings/components/BuildVersions'
import { Badge } from '@/components/ui/badge'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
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
        <p className="text-xs text-muted-foreground">{description ?? ' '}</p>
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
          <ChartContainer config={config} className="mx-auto aspect-square max-h-[180px]">
            <PieChart>
              <ChartTooltip content={<ChartTooltipContent nameKey="key" hideLabel />} />
              <Pie data={rows} dataKey="count" nameKey="key" innerRadius={45} strokeWidth={2}>
                {rows.map((row, index) => (
                  <Cell key={row.key} fill={chartVar(index)} />
                ))}
              </Pie>
            </PieChart>
          </ChartContainer>
          <ul className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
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
function SectionCard({
  title,
  to,
  status,
  empty,
  isEmpty,
  children,
}: {
  title: string
  to?: string
  status?: ReactNode
  empty: ReactNode
  isEmpty: boolean
  children: ReactNode
}) {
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
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                view all
                <ArrowRight aria-hidden className="size-3" />
              </Link>
            )}
          </CardAction>
        )}
      </CardHeader>
      <CardContent className={cn(isEmpty ? 'py-6 text-sm text-muted-foreground' : 'px-0')}>
        {isEmpty ? empty : children}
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
      // A failed fetch would otherwise read as a fleet that has never run an
      // orchestration, which sends the operator looking in the wrong place.
      empty={isError ? 'could not load orchestration runs.' : 'no runs yet.'}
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
      // Same trap as the runs panel: "no schedules yet" is a claim about the
      // config repo, and a dead controlplane must not be able to make it.
      empty={isError ? 'could not load schedules.' : 'no schedules yet.'}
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
                <code className="text-xs text-muted-foreground">{schedule.cron}</code>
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
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    const source = new EventSource(api.events.streamUrl, { withCredentials: true })
    source.onopen = () => setConnected(true)
    source.onerror = () => setConnected(false)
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
      // silent tail is distinguishable from a dropped connection.
      status={
        <Badge variant={connected ? 'default' : 'secondary'} className="gap-1.5">
          <Activity aria-hidden className="size-3" />
          {connected ? 'live' : 'connecting…'}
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
                  blank cell reads as a rendering fault. */}
              <TableCell className="text-right text-muted-foreground">
                {event.agent_id ?? '-'}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SectionCard>
  )
}

const HISTORY_EVENTS = 500
const MAX_POINTS = 60

const fleetConvergeConfig = {
  changed: { label: 'changed', theme: { light: '#2563eb', dark: '#3b82f6' } },
  failed: { label: 'failed', color: 'var(--destructive)' },
} satisfies ChartConfig

type ConvergePoint = { time: string; changed: number; failed: number }

// Fleet-wide converge history from the events stream: each state/result event
// carries its converge report, so we replay recent history and plot resources
// changed and failed per converge over time across all agents. Cheap: one SSE
// connection, no extra fetches. Unchanged is omitted: summed across the fleet it
// dwarfs the churn and failures that actually signal health. Fast-path no-op
// converges carry no summary line and are skipped. Deduped by event id so a
// stream reconnect (which replays history) does not double-count.
function ConvergeHistory() {
  const [points, setPoints] = useState<ConvergePoint[]>([])

  useEffect(() => {
    const seen = new Set<string>()
    const collected: ConvergePoint[] = []
    const source = new EventSource(api.events.historyUrl(HISTORY_EVENTS), { withCredentials: true })
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as FleetEvent
        if (event.category !== 'state' || event.name !== 'result' || seen.has(event.id)) return
        const report = typeof event.data?.result === 'string' ? event.data.result : ''
        const m = report.match(/(\d+)\s+changed,\s+(\d+)\s+failed,\s+(\d+)\s+unchanged/i)
        if (!m) return
        seen.add(event.id)
        collected.push({ time: event.timestamp, changed: Number(m[1]), failed: Number(m[2]) })
        collected.sort((a, b) => a.time.localeCompare(b.time))
        setPoints(collected.slice(-MAX_POINTS))
      } catch {
        // Ignore keepalive comments and malformed frames.
      }
    }
    return () => source.close()
  }, [])

  if (points.length < 2) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle>converge history</CardTitle>
      </CardHeader>
      <CardContent>
        <ChartContainer config={fleetConvergeConfig} className="h-48 w-full">
          <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="time" hide />
            <YAxis width={28} tickLine={false} axisLine={false} allowDecimals={false} />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) => {
                    const t = payload?.[0]?.payload?.time as string | undefined
                    return t ? new Date(t).toLocaleString() : ''
                  }}
                />
              }
            />
            <Line
              type="monotone"
              dataKey="changed"
              stroke="var(--color-changed)"
              strokeWidth={2}
              dot={false}
            />
            <Line
              type="monotone"
              dataKey="failed"
              stroke="var(--color-failed)"
              strokeWidth={2}
              dot={false}
            />
            <ChartLegend content={<ChartLegendContent />} />
          </LineChart>
        </ChartContainer>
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
      <span className="text-destructive/70">{detail}</span>
      <ArrowRight aria-hidden className="ml-auto size-4 shrink-0" />
    </Link>
  )
}

// A fleet can report twenty distinct os strings; joined they would wrap a stat
// cell into a paragraph and knock the band's numbers out of line. Name the most
// common few, count the rest, and keep the whole list on hover: the donut below
// carries the full breakdown either way.
function FactSummary({ rows }: { rows: { key: string; count: number }[] }) {
  if (rows.length === 0) return <>-</>

  const named = rows.slice(0, 3).map((row) => row.key)
  const rest = rows.length - named.length
  const full = rows.map((row) => row.key).join(', ')

  return (
    <span className="line-clamp-2 break-words" title={full}>
      {named.join(', ')}
      {rest > 0 && ` +${rest} more`}
    </span>
  )
}

export function View() {
  const { data: agents, isLoading, isError } = useQuery(agentsQuery())
  const { data: stateTasks } = useQuery(latestStateTasksQuery())
  const { enabled: patchEnabled } = usePatchFeature()

  const list = agents ?? []
  const total = list.length
  const online = list.filter((agent) => agent.status === 'online').length
  const offline = list.filter((agent) => agent.status === 'offline').length
  const unreachable = list.filter((agent) => agent.status === 'unreachable').length

  const healthPct = total ? Math.round((online / total) * 100) : 0

  // Fleet convergence, keyed off each agent's latest converge (state) task.
  // note: a completed dry-run that reported drift still counts as
  // "converged" here: the signal is converge success/failure, not clean/dirty.
  const stateByAgent = new Map((stateTasks ?? []).map((task) => [task.agent_id, task.status]))
  const converged = list.filter((agent) => stateByAgent.get(agent.id) === 'completed').length
  const convergeFailed = list.filter((agent) => stateByAgent.get(agent.id) === 'failed').length
  const converging = list.filter((agent) => {
    const status = stateByAgent.get(agent.id)
    return status === 'pending' || status === 'running'
  }).length
  const neverConverged = total - converged - convergeFailed - converging

  // Patch posture, read from the facts these agents already carry rather than
  // from a request of its own, and through the patch feature's own functions so
  // "security updates" means the same thing here as it does there.
  // Every tile and banner below links to /patch, so they follow the feature's
  // switch: a deployment that never turned it on has no page for them to lead to.
  const patchRows = list.map(toPatchRow)
  const patch = patchTotals(patchRows)
  const fleetReportsPatch = patchEnabled && anyReported(patchRows)

  const byStatus = countBy(list, (agent) => agent.status)
  const byOperatingSystem = countBy(list, (agent) => agent.facts?.os || 'unknown')
  const byArchitecture = countBy(list, (agent) => agent.facts?.arch || 'unknown')

  const recent = [...list]
    .sort((a, b) => +new Date(b.last_seen) - +new Date(a.last_seen))
    .slice(0, 8)

  if (isLoading) {
    return (
      <Page>
        <Skeleton className="h-[112px] rounded-xl" />
        <div className="grid gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-[244px] rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-[220px] rounded-xl" />
      </Page>
    )
  }

  // A dead controlplane returns no agents, which is indistinguishable from an
  // empty fleet, and "no agents yet" would send the operator off to check
  // enrolment instead of the control plane.
  if (isError) {
    return (
      <Page>
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
            <div className="rounded-full bg-destructive/10 p-3 text-destructive">
              <AlertTriangle className="size-6" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">could not load the fleet</p>
              <p className="text-sm text-muted-foreground">
                the controlplane request failed; the dashboard fills in once it answers.
              </p>
            </div>
          </CardContent>
        </Card>
      </Page>
    )
  }

  if (total === 0) {
    return (
      <Page>
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
            <div className="rounded-full bg-muted p-3 text-muted-foreground">
              <Server className="size-6" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">no agents yet</p>
              <p className="text-sm text-muted-foreground">
                start one with <code>make stack.up</code> and it will register itself here.
              </p>
            </div>
          </CardContent>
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

      <StatBand cols="grid-cols-2 sm:grid-cols-4">
        <Stat
          label="agents"
          value={total}
          icon={<Server className="size-4" />}
          sub={`${healthPct}% online`}
          to="/agents"
        />
        {/* The tiles carry their own filter now. A tile that counts something
            and then links to an unfiltered list makes the reader do the
            filtering again by hand, which at a thousand agents is the whole
            problem. */}
        <Stat
          label="online"
          value={online}
          icon={<CheckCircle2 className="size-4" />}
          sub={`${online} of ${total} reporting`}
          to="/agents"
          search={{ status: 'online' }}
        />
        <Stat
          label="offline"
          value={offline}
          icon={<CircleOff className="size-4" />}
          to="/agents"
          search={{ status: 'offline' }}
        />
        <Stat
          label="unreachable"
          value={unreachable}
          icon={<AlertTriangle className="size-4" />}
          alert={unreachable > 0}
          to="/agents"
          search={{ status: 'unreachable' }}
        />
      </StatBand>

      <StatBand cols="grid-cols-1 sm:grid-cols-3">
        <Stat
          label="operating systems"
          value={byOperatingSystem.length}
          icon={<MonitorCog className="size-4" />}
          sub={<FactSummary rows={byOperatingSystem} />}
          size="compact"
        />
        <Stat
          label="architectures"
          value={byArchitecture.length}
          icon={<Cpu className="size-4" />}
          sub={<FactSummary rows={byArchitecture} />}
          size="compact"
        />
        <Stat
          label="fleet health"
          value={`${healthPct}%`}
          icon={<CheckCircle2 className="size-4" />}
          sub={`${online} online · ${offline + unreachable} down`}
          size="compact"
          alert={healthPct < 50}
        />
      </StatBand>

      <StatBand cols="grid-cols-2 sm:grid-cols-4">
        <Stat
          label="converged"
          value={converged}
          icon={<CheckCircle2 className="size-4" />}
          sub={`${converged} of ${total} agents`}
          size="compact"
        />
        <Stat
          label="failed"
          value={convergeFailed}
          icon={<AlertTriangle className="size-4" />}
          sub="last converge errored"
          size="compact"
          alert={convergeFailed > 0}
          to="/agents"
        />
        <Stat
          label="converging"
          value={converging}
          icon={<RefreshCw className="size-4" />}
          sub="in progress"
          size="compact"
        />
        <Stat
          label="never converged"
          value={neverConverged}
          icon={<CircleDashed className="size-4" />}
          sub="no converge yet"
          size="compact"
        />
      </StatBand>

      {/* Hidden entirely when no agent reports posture: a band of zeroes across a
          fleet whose agents predate these facts is not a reassuring number, it is
          a wrong one. The patch page explains coverage properly. */}
      {fleetReportsPatch && (
        <StatBand cols="grid-cols-2 sm:grid-cols-4">
          <Stat
            label="security updates"
            value={patch.security}
            icon={<ShieldAlert className="size-4" />}
            sub={`${patch.securityPackages} waiting in total`}
            size="compact"
            alert={patch.security > 0}
            to="/patch"
          />
          <Stat
            label="updates pending"
            value={patch.pending}
            icon={<Package className="size-4" />}
            sub={`${patch.pendingPackages} waiting in total`}
            size="compact"
            to="/patch"
          />
          <Stat
            label="awaiting reboot"
            value={patch.reboot}
            icon={<RotateCcw className="size-4" />}
            sub="patched but not running it"
            size="compact"
            to="/patch"
          />
          <Stat
            label="posture unknown"
            value={patch.unknown}
            icon={<CircleHelp className="size-4" />}
            sub="these hosts have not said"
            size="compact"
            to="/patch"
          />
        </StatBand>
      )}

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
