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
  CircleOff,
  Cpu,
  MonitorCog,
  RefreshCw,
  Server,
} from 'lucide-react'
import { agentsQuery, latestStateTasksQuery } from '@/lib/queries/agents'
import { orchestrationRunsQuery } from '@/lib/queries/orchestrations'
import { schedulesQuery } from '@/lib/queries/schedules'
import { api } from '@/lib/api'
import type { FleetEvent, OrchestrationRun, Schedule } from '@/lib/api/types'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { Stat } from '@/components/Stat'
import { StatusBadge } from '@/components/StatusBadge'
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
// still lives in StatusBadge.
const chartVar = (index: number) => `var(--chart-${(index % 5) + 1})`

// AttachedRow joins its cells into one connected surface: a single Card outline
// wrapping a hairline grid (gap-px over bg-border), so a row reads as one panel
// split into cells rather than floating cards.
function AttachedRow({ cols, children }: { cols: string; children: ReactNode }) {
  return (
    <Card className="overflow-hidden p-0">
      <div className={cn('grid gap-px bg-border', cols)}>{children}</div>
    </Card>
  )
}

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
        <h3 className="font-heading text-base font-medium leading-snug">{title}</h3>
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
              <li key={row.key} className="flex items-center gap-1.5">
                <span
                  className="size-2 rounded-full"
                  style={{ backgroundColor: chartVar(index) }}
                />
                <span>{row.key}</span>
                <span className="text-foreground">{row.count}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  )
}

// A dashboard card with a titled header and an optional "view all" link, wrapping
// a compact table. Shared by the runs and schedules panels.
function SectionCard({
  title,
  to,
  empty,
  isEmpty,
  children,
}: {
  title: string
  to?: string
  empty: ReactNode
  isEmpty: boolean
  children: ReactNode
}) {
  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>{title}</CardTitle>
        {to && (
          <CardAction>
            <Link
              to={to}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              view all
              <ArrowRight className="size-3" />
            </Link>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className={cn(isEmpty ? 'py-6 text-sm text-muted-foreground' : 'px-0')}>
        {isEmpty ? empty : children}
      </CardContent>
    </Card>
  )
}

function runStatusVariant(
  status: OrchestrationRun['status'],
): 'default' | 'secondary' | 'destructive' {
  if (status === 'succeeded') return 'default'
  if (status === 'running') return 'secondary'
  return 'destructive'
}

// Recent orchestration runs: the five newest, with their outcome.
function RecentRuns() {
  const { data: runs } = useQuery(orchestrationRunsQuery())
  const recent = (runs ?? []).slice(0, 5)

  return (
    <SectionCard
      title="orchestration runs"
      to="/orchestration-runs"
      isEmpty={recent.length === 0}
      empty="no runs yet."
    >
      <Table>
        <TableBody>
          {recent.map((run) => (
            <TableRow key={run.id}>
              <TableCell className="px-6">
                <Link
                  to="/orchestration-runs/$runId"
                  params={{ runId: run.id }}
                  className="font-medium hover:underline"
                >
                  {run.name}
                </Link>
              </TableCell>
              <TableCell className="px-6 text-muted-foreground">
                <DateTooltip date={run.created_at} />
              </TableCell>
              <TableCell className="px-6 text-right">
                <Badge variant={runStatusVariant(run.status)}>{run.status}</Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </SectionCard>
  )
}

// lastRun renders a schedule's last run time, or 'never' if it has not run yet.
function lastRun(schedule: Schedule): string {
  return schedule.last_run_at ? new Date(schedule.last_run_at).toLocaleString() : 'never'
}

// Schedules: cron-triggered runs and orchestrations, with their last fire time.
function Schedules() {
  const { data: schedules } = useQuery(schedulesQuery())
  const recent = (schedules ?? []).slice(0, 5)

  return (
    <SectionCard
      title="schedules"
      to="/automation/schedules"
      isEmpty={recent.length === 0}
      empty="no schedules yet."
    >
      <Table>
        <TableBody>
          {recent.map((schedule) => (
            <TableRow key={schedule.id}>
              <TableCell className="px-6 font-medium">{schedule.name}</TableCell>
              <TableCell className="px-6">
                <code className="text-xs text-muted-foreground">{schedule.cron}</code>
              </TableCell>
              <TableCell className="px-6 text-right text-muted-foreground">
                <span className="font-mono text-xs">{lastRun(schedule)}</span>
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
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>events</CardTitle>
        <CardAction>
          <Link
            to="/events"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            <Activity
              className={cn('size-3', connected ? 'text-emerald-500' : 'text-muted-foreground')}
            />
            {connected ? 'live' : 'connecting…'}
          </Link>
        </CardAction>
      </CardHeader>
      <CardContent
        className={cn(events.length === 0 ? 'py-6 text-sm text-muted-foreground' : 'px-0')}
      >
        {events.length === 0 ? (
          'waiting for events…'
        ) : (
          <Table>
            <TableBody>
              {events.map((event) => (
                <TableRow key={event.id}>
                  <TableCell className="px-6 text-muted-foreground tabular-nums">
                    {new Date(event.timestamp).toLocaleTimeString()}
                  </TableCell>
                  <TableCell className="px-6">
                    <Badge variant="secondary">
                      {event.category}.{event.name}
                    </Badge>
                  </TableCell>
                  <TableCell className="px-6 text-right text-muted-foreground">
                    {event.agent_id ?? ''}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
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
            <Line type="monotone" dataKey="changed" stroke="var(--color-changed)" strokeWidth={2} dot={false} />
            <Line type="monotone" dataKey="failed" stroke="var(--color-failed)" strokeWidth={2} dot={false} />
            <ChartLegend content={<ChartLegendContent />} />
          </LineChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
}

function Header() {
  return (
    <p className="text-[13px] text-muted-foreground">
      an overview of your agent fleet and its health.
    </p>
  )
}

export function View() {
  const { data: agents, isLoading } = useQuery(agentsQuery())
  const { data: stateTasks } = useQuery(latestStateTasksQuery())

  const list = agents ?? []
  const total = list.length
  const online = list.filter((agent) => agent.status === 'online').length
  const offline = list.filter((agent) => agent.status === 'offline').length
  const unreachable = list.filter((agent) => agent.status === 'unreachable').length

  const healthPct = total ? Math.round((online / total) * 100) : 0

  // Fleet convergence, keyed off each agent's latest converge (state) task.
  // ponytail: a completed dry-run that reported drift still counts as
  // "converged" here: the signal is converge success/failure, not clean/dirty.
  const stateByAgent = new Map((stateTasks ?? []).map((task) => [task.agent_id, task.status]))
  const converged = list.filter((agent) => stateByAgent.get(agent.id) === 'completed').length
  const convergeFailed = list.filter((agent) => stateByAgent.get(agent.id) === 'failed').length
  const converging = list.filter((agent) => {
    const status = stateByAgent.get(agent.id)
    return status === 'pending' || status === 'running'
  }).length
  const neverConverged = total - converged - convergeFailed - converging

  const byStatus = countBy(list, (agent) => agent.status)
  const byOperatingSystem = countBy(list, (agent) => agent.facts?.os || 'unknown')
  const byArchitecture = countBy(list, (agent) => agent.facts?.arch || 'unknown')

  const recent = [...list]
    .sort((a, b) => +new Date(b.last_seen) - +new Date(a.last_seen))
    .slice(0, 8)

  if (isLoading) {
    return (
      <div className="space-y-6">
        <Header />
        <Skeleton className="h-[112px] rounded-xl" />
        <div className="grid gap-4 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-[244px] rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-[220px] rounded-xl" />
      </div>
    )
  }

  if (total === 0) {
    return (
      <div className="space-y-6">
        <Header />
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
            <div className="rounded-full bg-muted p-3 text-muted-foreground">
              <Server className="size-6" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">no agents yet</p>
              <p className="text-sm text-muted-foreground">
                start one with <code>make up</code> and it will register itself here.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <Header />

      {offline + unreachable > 0 && (
        <Link
          to="/agents"
          className="flex items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive transition-colors hover:bg-destructive/10"
        >
          <AlertTriangle className="size-4 shrink-0" />
          <span className="font-medium">
            {offline + unreachable} of {total} {total === 1 ? 'agent' : 'agents'} not reporting
          </span>
          <span className="text-destructive/70">offline or unreachable.</span>
          <ArrowRight className="ml-auto size-4" />
        </Link>
      )}

      {convergeFailed > 0 && (
        <Link
          to="/agents"
          className="flex items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive transition-colors hover:bg-destructive/10"
        >
          <AlertTriangle className="size-4 shrink-0" />
          <span className="font-medium">
            {convergeFailed} of {total} {total === 1 ? 'agent' : 'agents'} failed to converge
          </span>
          <span className="text-destructive/70">last converge errored.</span>
          <ArrowRight className="ml-auto size-4" />
        </Link>
      )}

      <AttachedRow cols="grid-cols-2 sm:grid-cols-4">
        <Stat
          label="agents"
          value={total}
          icon={<Server className="size-4" />}
          sub={`${healthPct}% online`}
          to="/agents"
        />
        <Stat
          label="online"
          value={online}
          icon={<CheckCircle2 className="size-4" />}
          sub={`${online} of ${total} reporting`}
          to="/agents"
        />
        <Stat
          label="offline"
          value={offline}
          icon={<CircleOff className="size-4" />}
          to="/agents"
        />
        <Stat
          label="unreachable"
          value={unreachable}
          icon={<AlertTriangle className="size-4" />}
          alert={unreachable > 0}
          to="/agents"
        />
      </AttachedRow>

      <AttachedRow cols="grid-cols-1 sm:grid-cols-3">
        <Stat
          label="operating systems"
          value={byOperatingSystem.length}
          icon={<MonitorCog className="size-4" />}
          sub={byOperatingSystem.map((row) => row.key).join(', ') || '-'}
          size="compact"
        />
        <Stat
          label="architectures"
          value={byArchitecture.length}
          icon={<Cpu className="size-4" />}
          sub={byArchitecture.map((row) => row.key).join(', ') || '-'}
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
      </AttachedRow>

      <AttachedRow cols="grid-cols-2 sm:grid-cols-4">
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
      </AttachedRow>

      <ConvergeHistory />

      <AttachedRow cols="lg:grid-cols-3">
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
      </AttachedRow>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>agents</CardTitle>
          <CardAction>
            <Link
              to="/agents"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              view all
              <ArrowRight className="size-3" />
            </Link>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="px-6">name</TableHead>
                <TableHead className="px-6">os / arch</TableHead>
                <TableHead className="px-6">last seen</TableHead>
                <TableHead className="px-6 text-right">status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent.map((agent) => (
                <TableRow key={agent.id}>
                  <TableCell className="px-6">
                    <Link
                      to="/agents/$agentId"
                      params={{ agentId: agent.id }}
                      className="font-medium hover:underline"
                    >
                      {agent.name}
                    </Link>
                  </TableCell>
                  <TableCell className="px-6 text-muted-foreground">
                    {agent.facts?.os && agent.facts?.arch
                      ? `${agent.facts.os} / ${agent.facts.arch}`
                      : '-'}
                  </TableCell>
                  <TableCell className="px-6 text-muted-foreground">
                    <DateTooltip date={agent.last_seen} />
                  </TableCell>
                  <TableCell className="px-6 text-right">
                    <StatusBadge status={agent.status} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <RecentRuns />
        <Schedules />
      </div>

      <EventsFeed />
    </div>
  )
}
