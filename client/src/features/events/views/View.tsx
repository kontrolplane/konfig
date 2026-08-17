import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, EyeOff, Pause, Play, ServerOff, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { agentsQuery } from '@/features/agents/queries'
import { convergeOutcome, isNoopEvent } from '@/features/agents/converge'
import type { FleetEvent } from '@/lib/api/types'
import { cn, relativeTime } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DateTooltip } from '@/components/DateTooltip'
import { ListCard, ListEmpty } from '@/components/List'
import { PageHeader } from '@/components/PageHeader'
import { PayloadView } from '@/components/PayloadView'
import { StateReport } from '@/features/agents/components/StateReport'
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

const COLUMNS = 4

// The categories the controlplane emits (its emitEvent call sites, plus the
// beacons in cmd/agent). Fixed rather than
// derived from what has arrived, so the filter does not shift under the cursor
// as events come in.
const CATEGORIES = [
  'agent',
  'state',
  'job',
  'beacon',
  'config',
  'schedule',
  'orchestration',
  'reactor',
] as const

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

    // The controlplane's own events. These carry no agent, so the detail column is
    // the only place they say anything: without a case here they fall to the
    // key=value default, which reads as noise next to a converge report.
    case 'config.synced': {
      const counts = (data.counts ?? {}) as Record<string, Record<string, number>>
      const parts = Object.entries(counts)
        .map(([kind, tally]) => {
          const moved = Object.entries(tally)
            .filter(([, n]) => n > 0)
            .map(([verb, n]) => `${n} ${verb}`)
          return moved.length > 0 ? `${kind} ${moved.join('/')}` : ''
        })
        .filter(Boolean)
      const sha = text(data.sha).slice(0, 7)
      return parts.length > 0 ? `${sha}: ${parts.join(', ')}` : `${sha}: synced, nothing changed`
    }
    case 'config.sync_failed':
      return text(data.error) || 'sync failed'
    case 'schedule.fired':
      return `${text(data.schedule)} (${text(data.cron)}) triggered ${text(data.orchestration) || text(data.function)}`
    case 'schedule.failed':
      return `${text(data.schedule)}: ${text(data.error)}`
    case 'orchestration.started':
      return `${text(data.orchestration)} started, ${text(data.steps)} step(s)`
    case 'orchestration.step':
      return `${text(data.step)}: ${text(data.status)}${data.total ? ` (${text(data.returned)}/${text(data.total)})` : ''}`
    case 'orchestration.completed':
      return `${text(data.orchestration)} ${text(data.status)}${data.failed_step ? ` at ${text(data.failed_step)}` : ''}`
    case 'reactor.fired':
      return `${text(data.reactor)} ran ${text(data.action)} on ${text(data.trigger_category)}.${text(data.trigger_event)}`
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
// the thing an operator is scanning for, so it gets the destructive badge.
// A status off the wire is a free-form string, so it cannot go through the typed
// StatusBadge; the mapping mirrors that component's, in particular so an
// orchestration step still running does not read as a green success.
function outcome(event: FleetEvent): { label: string; variant: OutcomeVariant } | undefined {
  const data = event.data ?? {}
  const status = text(data.status)
  const failed = status === 'failed' || text(data.error) !== ''
  if (!status && !failed) return undefined
  if (failed) return { label: 'failed', variant: 'destructive' }
  if (status === 'running') return { label: status, variant: 'info' }
  if (status === 'pending') return { label: status, variant: 'secondary' }
  return { label: status, variant: 'success' }
}

type OutcomeVariant = 'destructive' | 'info' | 'secondary' | 'success'

function EventDetail({ event }: { event: FleetEvent }) {
  const data = event.data ?? {}
  // The same two halves a task carries, copied onto the event: the report in
  // `result`, the one-line failure in `error` (internal/controlplane/main.go).
  // The row above stays led by the failure, which is what a scan of the column
  // is looking for; the dialog is where the report has to survive.
  const { body, headline } = convergeOutcome(text(data.result), text(data.error))
  const failed = text(data.error) !== '' || text(data.status) === 'failed'
  // A converge report is per-resource text; render it structured, like a task's.
  const isReport = event.category === 'state' || event.category === 'job'

  return (
    <>
      <DialogHeader className="gap-2">
        {/* Wraps rather than pushing the dialog wide: an agent id is a hostname
            and can be longer than the title line on a narrow window. */}
        <DialogTitle className="flex flex-wrap items-center gap-2">
          <code className="text-sm">
            {event.category}.{event.name}
          </code>
          {event.agent_id && <Badge variant="secondary">{event.agent_id}</Badge>}
        </DialogTitle>
        <DialogDescription>
          <code className="break-all text-xs">{event.id}</code> &middot;{' '}
          <DateTooltip date={event.timestamp} />
        </DialogDescription>
      </DialogHeader>

      <div className="mt-2 grid items-start gap-5 md:grid-cols-2 md:gap-8">
        <div className="space-y-2.5">
          {/* h3: the dialog's own title is the h2 above, so the two column
              labels nest under it rather than skipping a level. */}
          <h3 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            {headline ? 'report' : failed ? 'error' : 'result'}
          </h3>
          {isReport && body ? (
            <StateReport
              text={body}
              headline={headline}
              tone={failed ? 'failed' : 'muted'}
              className="max-h-[28rem]"
            />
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
          <h3 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            payload
          </h3>
          {/* An event's data carries the whole converge report in one field, so
              the field values are laid out as text rather than as a JSON string
              with its newlines escaped. The raw json is a click away. */}
          <PayloadView payload={event.data} className="max-h-[28rem]" />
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
  const [hideUnchanged, setHideUnchanged] = useState(true)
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

  const unchangedCount = useMemo(() => events.filter(isNoopEvent).length, [events])
  const visible = useMemo(
    () => (hideUnchanged ? events.filter((event) => !isNoopEvent(event)) : events),
    [events, hideUnchanged],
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
  const allHidden = hideUnchanged && events.length > 0 && visible.length === 0

  // The event cell holds the real control, the same split RowLink makes in
  // components/List.tsx: the keyboard and screen-reader path is that button, and
  // the row click stays a mouse convenience. A click that landed on a control of
  // its own is left to it rather than opening the dialog twice.
  function openEvent(clicked: MouseEvent<HTMLTableRowElement>, event: FleetEvent) {
    if (clicked.target instanceof HTMLElement && clicked.target.closest('a,button')) return
    setSelected(event)
  }

  return (
    <div>
      <PageHeader
        title="events"
        count={visible.length}
        description={
          <>
            a live tail of every agent lifecycle change, job return, state result, and beacon in
            this organisation. a{' '}
            <Link to="/automation" className="underline underline-offset-4 hover:text-foreground">
              reactor
            </Link>{' '}
            is what turns one of these into an action without anyone watching.
          </>
        }
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            {paused && bufferedCount > 0 && (
              <span className="text-xs tabular-nums text-muted-foreground">
                {bufferedCount} held
              </span>
            )}
            <Button
              variant="outline"
              size="sm"
              aria-pressed={paused}
              onClick={() => (paused ? resume() : setPaused(true))}
              title={paused ? 'resume the tail' : 'pause the tail'}
            >
              {paused ? (
                <Play aria-hidden className="size-4" />
              ) : (
                <Pause aria-hidden className="size-4" />
              )}
              {paused ? 'resume' : 'pause'}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={events.length === 0}
              onClick={() => setEvents([])}
              title="clear the events held in this view"
            >
              <Trash2 aria-hidden className="size-4" />
              clear
            </Button>
            {/* role=status: a stream that drops announces itself, since the rest
                of the page just stops changing and looks like a quiet fleet. */}
            <Badge role="status" variant={connected ? 'default' : 'secondary'} className="gap-1.5">
              <Activity aria-hidden className="size-3" />
              {connected ? (paused ? 'paused' : 'live') : 'connecting…'}
            </Badge>
          </div>
        }
      />

      {/* Category filter: a converge fleet-wide floods the tail with
          state.result, so narrowing to beacons or job returns is what makes the
          page readable during real activity. */}
      <div
        role="group"
        aria-label="narrow the tail"
        className="mb-3 flex flex-wrap items-center gap-1.5"
      >
        {(['all', ...CATEGORIES] as const).map((value) => {
          const count = value === 'all' ? visible.length : (counts[value] ?? 0)
          return (
            <Button
              key={value}
              variant={category === value ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              aria-pressed={category === value}
              onClick={() => setCategory(value)}
            >
              {value}
              <span className="tabular-nums text-muted-foreground">{count}</span>
            </Button>
          )
        })}

        {/* Only offered once there is something to hide, so the control does not
            sit there inert on a quiet page. */}
        {unchangedCount > 0 && (
          <Button
            variant={hideUnchanged ? 'secondary' : 'ghost'}
            size="sm"
            className="ml-auto h-7 gap-1.5 px-2.5 text-xs"
            aria-pressed={hideUnchanged}
            onClick={() => setHideUnchanged((on) => !on)}
            title={
              hideUnchanged
                ? 'show the converges that changed nothing'
                : 'hide the converges that changed nothing and failed nothing'
            }
          >
            <EyeOff aria-hidden className="size-3.5" />
            hide unchanged
            <span className="tabular-nums text-muted-foreground">{unchangedCount}</span>
          </Button>
        )}
      </div>

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead className="w-28">time</TableHead>
              <TableHead className="w-56">event</TableHead>
              <TableHead>agent</TableHead>
              <TableHead>detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {shown.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={noAgents ? ServerOff : allHidden ? EyeOff : Activity}
                title={
                  noAgents
                    ? 'no agents in this organisation'
                    : allHidden
                      ? 'every event here was an unchanged converge'
                      : events.length > 0
                        ? `no ${category} events`
                        : 'waiting for events'
                }
                hint={
                  noAgents ? (
                    <>
                      every event here comes from an agent. an agent joins this organisation by
                      enrolling with its{' '}
                      <Link
                        to="/access/organisation"
                        className="underline underline-offset-4 hover:text-foreground"
                      >
                        agent token
                      </Link>
                      ; one enrolled elsewhere reports to that organisation instead.
                    </>
                  ) : allHidden ? (
                    `all ${events.length} events in the tail are converges that changed nothing. the tail is still running; turn off "hide unchanged" to see them.`
                  ) : events.length > 0 ? (
                    'nothing in this category yet. the tail is still running.'
                  ) : (
                    'agent lifecycle, job returns, state results, and beacons appear here as they happen. a converge or a `konfig run` fills this immediately.'
                  )
                }
              />
            )}

            {shown.map((event) => {
              const result = outcome(event)
              return (
                <TableRow
                  key={event.id}
                  className="cursor-pointer"
                  onClick={(clicked) => openEvent(clicked, event)}
                >
                  <TableCell className="py-2.5 tabular-nums text-muted-foreground">
                    <DateTooltip date={event.timestamp} />
                  </TableCell>
                  <TableCell className="py-2.5">
                    <div className="flex items-center gap-2">
                      <Badge asChild variant="secondary">
                        <button
                          type="button"
                          onClick={() => setSelected(event)}
                          aria-label={`open the ${event.category}.${event.name} event from ${relativeTime(event.timestamp)}`}
                        >
                          {event.category}.{event.name}
                        </button>
                      </Badge>
                      {result && <Badge variant={result.variant}>{result.label}</Badge>}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-48 py-2.5 font-medium">
                    {/* The controlplane's own events carry no agent, and an agent
                        id is a hostname, so the cell both fills and truncates. */}
                    <div className="truncate">
                      {event.agent_id ?? <span className="text-muted-foreground/40">—</span>}
                    </div>
                  </TableCell>
                  {/* Takes the table's spare width and truncates inside itself: a
                      converge summary or a rendered path is longer than the
                      column, and a td cannot ellipsise its own text. */}
                  <TableCell className="w-full max-w-0 py-2.5 text-muted-foreground">
                    <div className="truncate font-mono text-xs">{describe(event)}</div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </ListCard>

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="sm:max-w-5xl">
          {selected && <EventDetail event={selected} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}
