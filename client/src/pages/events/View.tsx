import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, EyeOff, Pause, Play, ServerOff, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { agentsQuery } from '@/lib/queries/agents'
import { isNoopEvent } from '@/lib/converge'
import type { FleetEvent } from '@/lib/api/types'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DateTooltip } from '@/components/DateTooltip'
import { StateReport } from '@/components/StateReport'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// The tail keeps only the most recent events in memory; a live view is not a log.
const MAX_EVENTS = 200

// The categories the controlplane emits (docs/events.md). Fixed rather than
// derived from what has arrived, so the filter does not shift under the cursor
// as events come in.
const CATEGORIES = ['agent', 'state', 'job', 'beacon'] as const

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value)
}

// The one line of a report worth putting in a table cell. A converge report
// carries "summary: N changed, M failed, K unchanged"; prefer that wherever it
// sits, since a partial converge can open with a note line instead. Anything
// else (a command's output, an error) shows its first line.
function reportLine(body: string): string {
  const lines = body.split('\n').filter((line) => line.trim() !== '')
  const summary = lines.find((line) => line.toLowerCase().startsWith('summary:'))
  if (summary) return summary.replace(/^summary:\s*/i, '')
  return lines[0] ?? ''
}

// describe renders each event as a sentence an operator can read at a glance.
// Without this the detail column is empty for lifecycle events and reads
// "status=completed" for a converge, which is the whole of what an event was
// showing before.
function describe(event: FleetEvent): string {
  const data = event.data ?? {}
  const body = text(data.error) || text(data.result)

  switch (`${event.category}.${event.name}`) {
    case 'agent.registered': {
      const facts = (data.facts ?? {}) as Record<string, string>
      const shown = ['role', 'environment', 'os', 'arch']
        .filter((key) => facts[key])
        .map((key) => `${key}=${facts[key]}`)
      return shown.length > 0 ? shown.join('  ') : 'registered with the controlplane'
    }
    case 'agent.online':
      return 'resumed heartbeating'
    case 'agent.offline':
      return 'missed heartbeats past the liveness cutoff'
    case 'agent.deregistered':
      return 'removed from the fleet'
    case 'state.result':
      return body ? reportLine(body) : 'converged'
    case 'job.returned':
      return body ? reportLine(body) : text(data.status)
    case 'beacon.agent_booted':
      return 'agent process started'
    case 'beacon.file_changed':
      return text(data.path)
    case 'beacon.service_down':
      return `${text(data.service)} stopped`
    case 'beacon.service_up':
      return `${text(data.service)} recovered`
    case 'beacon.disk_high':
      return `${text(data.mount_point)} at ${text(data.used_percent)}% (threshold ${text(data.threshold)}%)`
    default: {
      // An event type this page does not know yet: show its payload keys rather
      // than an empty cell.
      const parts = Object.entries(data)
        .filter(([, value]) => value !== '' && value !== undefined && value !== null)
        .slice(0, 4)
        .map(([key, value]) => `${key}=${text(value)}`)
      return parts.join('  ')
    }
  }
}

// An event's outcome, when it carries one: a failed converge or job return is
// the thing an operator is scanning for, so it gets a red badge.
function outcome(event: FleetEvent): { label: string; failed: boolean } | undefined {
  const data = event.data ?? {}
  const status = text(data.status)
  const failed = status === 'failed' || text(data.error) !== ''
  if (!status && !failed) return undefined
  return { label: failed ? 'failed' : status, failed }
}

function EventDetail({ event }: { event: FleetEvent }) {
  const data = event.data ?? {}
  const body = text(data.error) || text(data.result)
  const failed = text(data.error) !== '' || text(data.status) === 'failed'
  // A converge report is per-resource text; render it structured, like a task's.
  const isReport = event.category === 'state' || event.category === 'job'

  return (
    <>
      <DialogHeader className="gap-2">
        <DialogTitle className="flex items-center gap-2">
          <code className="text-sm">
            {event.category}.{event.name}
          </code>
          {event.agent_id && <Badge variant="secondary">{event.agent_id}</Badge>}
        </DialogTitle>
        <DialogDescription>
          <code className="text-xs">{event.id}</code> &middot;{' '}
          <DateTooltip date={event.timestamp} />
        </DialogDescription>
      </DialogHeader>

      <div className="mt-2 grid items-start gap-5 md:grid-cols-2 md:gap-8">
        <div className="space-y-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {failed ? 'error' : 'result'}
          </div>
          {isReport && body ? (
            <StateReport text={body} tone={failed ? 'failed' : 'muted'} className="max-h-[28rem]" />
          ) : (
            <pre
              className={cn(
                'max-h-[28rem] overflow-auto rounded-lg border p-4 font-mono text-xs leading-relaxed',
                failed
                  ? 'border-destructive/30 bg-destructive/10 text-destructive'
                  : 'border-border bg-muted/40',
              )}
            >
              {body || describe(event)}
            </pre>
          )}
        </div>

        <div className="space-y-2.5">
          <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            payload
          </div>
          {/* Wrapped, not scrolled sideways: an event payload carries the whole
              converge report on one line, and a horizontal scrollbar hides it. */}
          <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/40 p-4 font-mono text-xs leading-relaxed">
            {JSON.stringify(event.data ?? {}, null, 2)}
          </pre>
        </div>
      </div>
    </>
  )
}

export function View() {
  const [events, setEvents] = useState<FleetEvent[]>([])
  const [connected, setConnected] = useState(false)
  const [category, setCategory] = useState<string>('all')
  // Drop converges that changed nothing, so a steady fleet's tail is not wall to
  // wall "0 changed, 0 failed" and the events that mean something stay on screen.
  const [hideNoops, setHideNoops] = useState(false)
  const [paused, setPaused] = useState(false)
  const [selected, setSelected] = useState<FleetEvent | null>(null)
  // While paused the tail keeps arriving into a buffer instead of the list, so
  // resuming loses nothing and reading a report is not yanked out from under you.
  const buffered = useRef<FleetEvent[]>([])
  const [bufferedCount, setBufferedCount] = useState(0)
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  // Every event on this stream is emitted by an agent, and the stream is scoped
  // to the caller's organisation. With no agents enrolled here the page is
  // permanently empty, which is worth saying outright rather than leaving the
  // operator watching a live-but-silent tail.
  const { data: agents } = useQuery(agentsQuery())
  const noAgents = agents !== undefined && agents.length === 0

  useEffect(() => {
    // withCredentials sends the Authorization cookie so the stream is org-scoped.
    // history=N replays recent events before the live tail, so the page opens
    // with context instead of waiting for the next thing to happen.
    const source = new EventSource(api.events.historyUrl(MAX_EVENTS), { withCredentials: true })

    source.onopen = () => setConnected(true)
    source.onerror = () => setConnected(false)
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as FleetEvent
        if (pausedRef.current) {
          buffered.current = [event, ...buffered.current].slice(0, MAX_EVENTS)
          setBufferedCount(buffered.current.length)
          return
        }
        setEvents((current) => [event, ...current].slice(0, MAX_EVENTS))
      } catch {
        // Ignore keepalive comments and malformed frames.
      }
    }

    return () => source.close()
  }, [])

  function resume() {
    setEvents((current) => [...buffered.current, ...current].slice(0, MAX_EVENTS))
    buffered.current = []
    setBufferedCount(0)
    setPaused(false)
  }

  const noopCount = useMemo(() => events.filter(isNoopEvent).length, [events])
  const visible = useMemo(
    () => (hideNoops ? events.filter((event) => !isNoopEvent(event)) : events),
    [events, hideNoops],
  )

  // Counted over the visible set, not the raw tail: a category badge reading 40
  // next to a table showing 3 rows is worse than no count at all.
  const counts = useMemo(() => {
    const byCategory: Record<string, number> = {}
    for (const event of visible) byCategory[event.category] = (byCategory[event.category] ?? 0) + 1
    return byCategory
  }, [visible])

  const shown = category === 'all' ? visible : visible.filter((e) => e.category === category)

  // The tail is not empty, the filter emptied it: say so, rather than claiming
  // nothing has happened while events are arriving and being hidden.
  const allHidden = hideNoops && events.length > 0 && visible.length === 0

  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="flex items-center gap-2 text-xl font-semibold">
          events
          {visible.length > 0 && (
            <span className="text-sm font-normal tabular-nums text-muted-foreground">
              {visible.length}
            </span>
          )}
        </h1>
        <div className="flex items-center gap-2">
          {paused && bufferedCount > 0 && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {bufferedCount} held
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => (paused ? resume() : setPaused(true))}
            title={paused ? 'resume the tail' : 'pause the tail'}
          >
            {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
            {paused ? 'resume' : 'pause'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={events.length === 0}
            onClick={() => setEvents([])}
            title="clear the events held in this view"
          >
            <Trash2 className="size-4" />
            clear
          </Button>
          <Badge variant={connected ? 'default' : 'secondary'} className="gap-1.5">
            <Activity className="size-3" />
            {connected ? (paused ? 'paused' : 'live') : 'connecting…'}
          </Badge>
        </div>
      </div>

      {/* Category filter: a converge fleet-wide floods the tail with
          state.result, so narrowing to beacons or job returns is what makes the
          page readable during real activity. */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        {(['all', ...CATEGORIES] as const).map((value) => {
          const count = value === 'all' ? events.length : (counts[value] ?? 0)
          return (
            <Button
              key={value}
              variant={category === value ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => setCategory(value)}
            >
              {value}
              <span className="tabular-nums text-muted-foreground">{count}</span>
            </Button>
          )
        })}

        {/* Only offered once there is something to hide, so the control does not
            sit there inert on a quiet page. */}
        {noopCount > 0 && (
          <Button
            variant={hideNoops ? 'secondary' : 'ghost'}
            size="sm"
            className="ml-auto h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => setHideNoops((on) => !on)}
            title={
              hideNoops
                ? 'show converges that changed nothing'
                : 'hide converges that changed nothing and failed nothing'
            }
          >
            <EyeOff className="size-3.5" />
            hide no-ops
            <span className="tabular-nums text-muted-foreground">{noopCount}</span>
          </Button>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead className="w-28 px-4">time</TableHead>
              <TableHead className="w-56 px-4">event</TableHead>
              <TableHead className="px-4">agent</TableHead>
              <TableHead className="px-4">detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="whitespace-normal px-4 py-12">
                  <div className="mx-auto flex max-w-md flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      {noAgents ? (
                        <ServerOff className="size-5" />
                      ) : allHidden ? (
                        <EyeOff className="size-5" />
                      ) : (
                        <Activity className="size-5" />
                      )}
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">
                        {noAgents
                          ? 'no agents in this organisation'
                          : allHidden
                            ? 'nothing but no-op converges'
                            : events.length > 0
                              ? `no ${category} events`
                              : 'waiting for events'}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {noAgents ? (
                          <>
                            every event here comes from an agent. an agent joins this organisation
                            by enrolling with its{' '}
                            <Link
                              to="/access/organisation"
                              className="underline underline-offset-4 hover:text-foreground"
                            >
                              agent token
                            </Link>
                            ; one enrolled elsewhere reports to that organisation instead.
                          </>
                        ) : allHidden ? (
                          `all ${events.length} events in the tail are converges that changed nothing. the tail is still running — turn off "hide no-ops" to see them.`
                        ) : events.length > 0 ? (
                          'nothing in this category yet. the tail is still running.'
                        ) : (
                          'agent lifecycle, job returns, state results, and beacons appear here as they happen. a converge or a `konfig run` fills this immediately.'
                        )}
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {shown.map((event) => {
              const result = outcome(event)
              return (
                <TableRow
                  key={event.id}
                  className="cursor-pointer"
                  onClick={() => setSelected(event)}
                >
                  <TableCell className="px-4 py-2.5 text-muted-foreground tabular-nums">
                    <DateTooltip date={event.timestamp} />
                  </TableCell>
                  <TableCell className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <Badge variant="secondary">
                        {event.category}.{event.name}
                      </Badge>
                      {result && (
                        <Badge variant={result.failed ? 'destructive' : 'success'}>
                          {result.label}
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="px-4 py-2.5 font-medium">{event.agent_id ?? ''}</TableCell>
                  <TableCell className="max-w-md truncate px-4 py-2.5 text-muted-foreground">
                    <span className="font-mono text-xs">{describe(event)}</span>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="sm:max-w-5xl">
          {selected && <EventDetail event={selected} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}
