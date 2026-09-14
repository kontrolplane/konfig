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
import { outcomeVariant } from '@/components/StatusBadge'
import {
  ListCard,
  ListEmpty,
  ListLoading,
  ListNoMatches,
  RowChevron,
  RowFill,
} from '@/components/List'
import { PageHeader } from '@/components/PageHeader'
import { FleetFlow } from '@/components/FleetFlow'
import { PayloadView } from '@/components/PayloadView'
import { HintTooltip } from '@/components/HintTooltip'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { labelClass } from '@/components/typography'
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

// time, event, agent, detail, and the chevron that says the row opens something.
const COLUMNS = 5

// The two dialog panes and the report beside them are one reading surface, so
// their scroll height is one number: three separate `max-h-[28rem]` literals
// could drift apart and leave the two columns of the dialog ending at different
// heights.
const PANE_HEIGHT = 'max-h-112'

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
//
// An event type this page does not know yet: show its payload keys rather than
// an empty cell.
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
      const parts = Object.entries(data)
        .filter(([, value]) => value !== '' && value !== undefined && value !== null)
        .slice(0, 4)
        .map(([key, value]) => `${key}=${text(value)}`)
      return parts.join('  ')
    }
  }
}

// An event's outcome, when it carries one: a failed converge or job return is
// the thing an operator is scanning for.
//
// The status arrives as a free-form string, so it cannot go through the typed
// StatusBadge, but the variant comes from the shared outcomeVariant rather than
// a fourth copy of the mapping - the copy that lived here reached for
// `destructive` where the rest of the console uses `error`.
function outcome(event: FleetEvent) {
  const data = event.data ?? {}
  const status = text(data.status)
  const failed = status === 'failed' || text(data.error) !== ''
  if (!status && !failed) return undefined
  return { label: failed ? 'failed' : status, variant: outcomeVariant(status, failed) }
}

// The same two halves a task carries, copied onto the event: the report in
// `result`, the one-line failure in `error` (internal/controlplane/main.go).
// The row above stays led by the failure, which is what a scan of the column is
// looking for; the dialog is where the report has to survive.
//
// A converge report is per-resource text; render it structured, like a task's.
function EventDetail({ event }: { event: FleetEvent }) {
  const data = event.data ?? {}
  const { body, headline } = convergeOutcome(text(data.result), text(data.error))
  const failed = text(data.error) !== '' || text(data.status) === 'failed'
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
          <code className="break-all text-ui">{event.id}</code> &middot;{' '}
          <DateTooltip date={event.timestamp} />
        </DialogDescription>
      </DialogHeader>

      <div className="mt-2 grid items-start gap-5 md:grid-cols-2 md:gap-8">
        <div className="space-y-2.5">
          {/* h3: the dialog's own title is the h2 above, so the two column
              labels nest under it rather than skipping a level. */}
          <h3 className={labelClass}>{headline ? 'report' : failed ? 'error' : 'result'}</h3>
          {isReport && body ? (
            <StateReport
              text={body}
              headline={headline}
              tone={failed ? 'failed' : 'muted'}
              className={PANE_HEIGHT}
            />
          ) : (
            <pre
              className={cn(
                PANE_HEIGHT,
                'overflow-auto rounded-lg border p-4 font-mono text-ui leading-relaxed',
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
          <h3 className={labelClass}>payload</h3>
          {/* An event's data carries the whole converge report in one field, so
              the field values are laid out as text rather than as a JSON string
              with its newlines escaped. The raw json is a click away. */}
          <PayloadView payload={event.data} className={PANE_HEIGHT} />
        </div>
      </div>
    </>
  )
}

// View tails the fleet's event stream.
//
// history=N replays recent events before the live tail, so the page opens with
// context instead of waiting for the next thing to happen. Category counts are
// taken over the visible set rather than the raw tail, since a badge reading 40
// next to a table showing 3 rows is worse than no count at all. When the filter
// empties the table the page says so, rather than claiming nothing has happened
// while events are arriving and being hidden.
// Converges that changed nothing are dropped, so a steady fleet's tail is not
// wall to wall "0 changed, 0 failed" and the events that mean something stay on
// screen. While paused the tail keeps arriving into a buffer rather than the
// list, so resuming loses nothing and reading a report is not yanked out from
// under you.
//
// Every event on this stream is emitted by an agent, and the stream is scoped to
// the caller's organisation, so with no agents enrolled the page is permanently
// empty - worth saying outright rather than leaving the operator watching a
// live-but-silent tail.
export function View() {
  const [events, setEvents] = useState<FleetEvent[]>([])
  const [connected, setConnected] = useState(false)
  // Tracked apart from `connected`, because the two used to be one flag: a
  // controlplane that was down set connected=false, which renders the same
  // "connecting…" badge as the first second of a healthy page, and the table
  // fell through to the first-run empty state. A dead stream read as an idle
  // fleet, which is the opposite of what it is.
  const [failed, setFailed] = useState(false)
  const [category, setCategory] = useState<string>('all')
  const [hideUnchanged, setHideUnchanged] = useState(true)
  const [paused, setPaused] = useState(false)
  const [selected, setSelected] = useState<FleetEvent | null>(null)
  const buffered = useRef<FleetEvent[]>([])
  const [bufferedCount, setBufferedCount] = useState(0)
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  const { data: agents } = useQuery(agentsQuery())
  const noAgents = agents !== undefined && agents.length === 0

  useEffect(() => {
    const source = new EventSource(api.events.historyUrl(MAX_EVENTS), { withCredentials: true })

    source.onopen = () => {
      setConnected(true)
      setFailed(false)
    }
    // EventSource retries on its own, so this fires again on each failed attempt
    // and clears the moment a retry opens.
    source.onerror = () => {
      setConnected(false)
      setFailed(true)
    }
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

  const counts = useMemo(() => {
    const byCategory: Record<string, number> = {}
    for (const event of visible) byCategory[event.category] = (byCategory[event.category] ?? 0) + 1
    return byCategory
  }, [visible])

  const shown = category === 'all' ? visible : visible.filter((e) => e.category === category)

  const allHidden = hideUnchanged && events.length > 0 && visible.length === 0
  // history=200 replays before the live tail, so the first paint of a healthy
  // page has no events either: skeletons rather than "waiting for events",
  // which would flash the first-run state at every operator who opens the page.
  const connecting = !connected && !failed && events.length === 0

  // The event cell holds the real control, the same split RowLink makes in
  // components/List.tsx: the keyboard and screen-reader path is that button, and
  // the row click stays a mouse convenience. A click that landed on a control of
  // its own is left to it rather than opening the dialog twice.
  function openEvent(clicked: MouseEvent<HTMLTableRowElement>, event: FleetEvent) {
    if (clicked.target instanceof HTMLElement) {
      const control = clicked.target.closest('a,button')
      // Mirrors RowLink's guard, including its exemption: a hint trigger marked
      // passthrough wraps the row's own content rather than being a control of
      // its own, so the detail column keeps both its tooltip and its click.
      if (control && !control.hasAttribute('data-hint-passthrough')) return
    }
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
              <span className="text-ui tabular-nums text-muted-foreground">
                {bufferedCount} held
              </span>
            )}
            {/* The explanatory half of each control goes through the console's
                tooltip rather than a native `title`: `title` is keyboard
                unreachable, and it ignores the disable-tooltips preference that
                every other hint in the app honours. */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  aria-pressed={paused}
                  onClick={() => (paused ? resume() : setPaused(true))}
                >
                  {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
                  {paused ? 'resume' : 'pause'}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{paused ? 'resume the tail' : 'pause the tail'}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={events.length === 0}
                  onClick={() => setEvents([])}
                >
                  <Trash2 aria-hidden />
                  clear
                </Button>
              </TooltipTrigger>
              <TooltipContent>clear the events held in this view</TooltipContent>
            </Tooltip>
            {/* role=status: a stream that drops announces itself, since the rest
                of the page just stops changing and looks like a quiet fleet.
                A dropped stream is its own state rather than a permanent
                "connecting…", which is what made a dead controlplane look like
                the first second of a healthy page. */}
            <Badge
              role="status"
              variant={failed ? 'error' : connected ? 'default' : 'secondary'}
              className="gap-1.5"
            >
              <Activity aria-hidden className="size-3" />
              {failed ? 'stream dropped' : connected ? (paused ? 'paused' : 'live') : 'connecting…'}
            </Badge>
          </div>
        }
      />

      <FleetFlow subject="events" className="mb-6" />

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
              className="gap-1.5"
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
            className="ml-auto gap-1.5"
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
              {/* The chevron column is an affordance, not data, so it stays out
                  of the header row a screen reader announces. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {connecting && <ListLoading colSpan={COLUMNS} />}

            {/* A stream that dropped is not a quiet fleet. The destructive tone
                and the wording send an operator to the controlplane rather than
                to their konfig.hcl, and the tail is still retrying underneath. */}
            {failed && shown.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={ServerOff}
                tone="error"
                title="the event stream dropped"
                hint="the connection to the controlplane failed; nothing can be tailed until it answers. the browser keeps retrying, and the tail resumes on its own once it does."
              />
            )}

            {/* The two filter outcomes are filter results, not emptiness: the
                first-run copy would tell an operator how to make events happen
                while events are arriving and being hidden. */}
            {!connecting && !failed && shown.length === 0 && allHidden && (
              <ListNoMatches colSpan={COLUMNS} label="events" />
            )}

            {!connecting && !failed && shown.length === 0 && !allHidden && events.length > 0 && (
              <ListNoMatches colSpan={COLUMNS} label={`${category} events`} />
            )}

            {!connecting && !failed && shown.length === 0 && events.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={noAgents ? ServerOff : Activity}
                title={noAgents ? 'no agents in this organisation' : 'waiting for events'}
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
                  className="group cursor-pointer"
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
                  {/* RowFill takes the table's spare width and truncates inside
                      itself, the same as every other list: a converge summary or
                      a rendered path is longer than the column, and a td cannot
                      ellipsise its own text.

                      The reveal goes through HintTooltip in `passthrough` mode:
                      the trigger is a real button, so it carries a role and
                      honours the tooltips preference, but it is exempt from the
                      row's click guard - otherwise the widest column of the row
                      would be the one place that stops opening the dialog. */}
                  <RowFill className="font-mono text-ui text-muted-foreground">
                    {/* Wider than the default hint panel, and mono like the cell
                        it reveals. What lands here is a converge summary line or
                        a rendered path - eighty-odd characters of structured
                        text, not a phrase - and at the default max-w-xs it came
                        out as a narrow column five lines tall. */}
                    <HintTooltip
                      hint={describe(event)}
                      contentClassName="max-w-lg font-mono"
                      underline={false}
                      passthrough
                    >
                      {describe(event)}
                    </HintTooltip>
                  </RowFill>
                  {/* The same trailing affordance the navigating lists carry:
                      without it nothing said the row opened anything. */}
                  <RowChevron />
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
