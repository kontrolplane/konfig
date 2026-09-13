import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, EyeOff, Pause, Play, ServerOff, Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { agentsQuery } from '@/features/agents/queries'
import { convergeOutcome, isNoopEvent } from '@/features/agents/converge'
import { eventsRoute } from '@/features/events/routes'
import catalogue from '@/lib/event-catalogue.json'
import type { FleetEvent } from '@/lib/api/types'
import { cn, relativeTime } from '@/lib/utils'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { DateTooltip } from '@/components/DateTooltip'
import { outcomeVariant } from '@/components/StatusBadge'
import {
  ListCard,
  ListEmpty,
  ListLoading,
  ListNoMatches,
  ListSearch,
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

// The categories the controlplane emits, taken from the event catalogue rather
// than re-typed here.
//
// The hand-kept literal this replaces was missing `inventory`, so
// `inventory.collected` events landed in the tail and in the "all" count but
// could never be isolated - and that drift would have repeated on the next
// category the controlplane grew. The catalogue is the declared source of truth
// for what is emitted (features/reactors/reactor.ts already reads it), and
// reading it at module load keeps the original property intact: the filter is
// fixed, so it does not shift under the cursor as events arrive.
const CATEGORIES = Object.keys(catalogue.categories)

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

// The tail's time column is a wall clock, not an age.
//
// `relativeTime` floors at a minute, so on a busy tail the whole top screenful
// read "just now" and the next one read "1m ago" - a column that carried no
// ordering information at all, which is the one thing a tail's time column
// exists for. It was also computed at render, so on a quiet page the ages froze
// until the next event arrived rather than ticking.
//
// The relative reading is still the right default for the audit log, which is
// read days later, so it stays in DateTooltip and the two readings meet in the
// panel here. This wants promoting to a `variant="clock"` on DateTooltip so the
// sr-only/dateTime handling lives in one place - see the handoff note.
function EventTime({ date }: { date: string }) {
  const at = new Date(date)
  const clock = at.toLocaleTimeString()
  const absolute = at.toLocaleString()
  return (
    <Tooltip>
      {/* Never a tab stop, for the reason DateTooltip writes down: these sit
          inside rows that open a dialog, and a focusable child gives an operator
          tabbing down the list a second stop per row that leads nowhere. The
          full instant therefore cannot be hover-only - dateTime carries it
          machine readably and the sr-only copy is what is read out. */}
      <TooltipTrigger asChild>
        <time dateTime={date}>
          {clock}
          <span className="sr-only"> ({absolute})</span>
        </time>
      </TooltipTrigger>
      <TooltipContent>
        {absolute} &middot; {relativeTime(date)}
      </TooltipContent>
    </Tooltip>
  )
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
          {/* data-verbatim: an agent id is a hostname the fleet chose, and the
              badge lowercasing rule is about the console's own chrome. Rendering
              `Web-07` as `web-07` is the console misreporting what it was
              told. */}
          {event.agent_id && (
            <Badge variant="secondary" data-verbatim>
              {event.agent_id}
            </Badge>
          )}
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

// One row of the tail, memoised.
//
// A fleet-wide converge lands hundreds of events, and each arrival used to
// re-render every one of the two hundred rows on screen - each of which mounts
// two Radix tooltip trees and called `describe(event)` twice over (once for the
// hint, once for the children). An event is immutable once it has arrived, so
// the only thing a row's render can depend on is the row: memo turns a flood
// into one render per new row, and describe/outcome are computed once here
// rather than twice per row per frame.
const EventRow = memo(function EventRow({
  event,
  onOpen,
}: {
  event: FleetEvent
  onOpen: (clicked: MouseEvent<HTMLTableRowElement>, event: FleetEvent) => void
}) {
  const result = outcome(event)
  const detail = describe(event)

  return (
    <TableRow className="group cursor-pointer" onClick={(clicked) => onOpen(clicked, event)}>
      <TableCell className="py-2.5 tabular-nums text-muted-foreground">
        <EventTime date={event.timestamp} />
      </TableCell>
      <TableCell className="py-2.5">
        <div className="flex items-center gap-2">
          {/* A Link rather than a button: the open event is a search param now,
              so *this* event - the one thing an operator wants to paste into an
              incident channel - has an address, and the badge behaves like every
              other address in the console under middle-click and
              open-in-new-tab. */}
          <Badge asChild variant="secondary">
            <Link
              to="/events"
              search={(previous) => ({ ...previous, event: event.id })}
              aria-label={`open the ${event.category}.${event.name} event from ${relativeTime(event.timestamp)}`}
            >
              {event.category}.{event.name}
            </Link>
          </Badge>
          {result && <Badge variant={result.variant}>{result.label}</Badge>}
        </div>
      </TableCell>
      <TableCell className="max-w-48 py-2.5 font-medium">
        {/* The controlplane's own events carry no agent, and an agent id is a
            hostname, so the cell both fills and truncates. Where there is an
            agent the cell is a link to it: the row's only other exit is a modal,
            so reaching the host an event concerns meant retyping its name into
            the fleet list. */}
        <div className="truncate">
          {event.agent_id ? (
            <Link
              to="/agents/$agentId"
              params={{ agentId: event.agent_id }}
              className="focus-ring rounded-sm underline-offset-4 hover:underline"
            >
              {event.agent_id}
            </Link>
          ) : (
            <span className="text-muted-foreground/40">—</span>
          )}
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
          hint={detail}
          contentClassName="max-w-lg font-mono"
          underline={false}
          passthrough
        >
          {detail}
        </HintTooltip>
      </RowFill>
      {/* The same trailing affordance the navigating lists carry:
          without it nothing said the row opened anything. */}
      <RowChevron />
    </TableRow>
  )
})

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
//
// The filter and the open event live in the URL (see routes.tsx). This is the
// page an operator has open *during* an incident, and until now nothing on it
// was linkable: not "the beacons mentioning nginx", not "everything from
// web-07", and least excusably not the one event being discussed.
export function View() {
  const search = eventsRoute.useSearch()
  const navigate = useNavigate({ from: '/events' })

  const category = search.category ?? 'all'
  // The URL names what is revealed, not what is suppressed: `unchanged=1` shows
  // the converges that changed nothing, and its absence is the default.
  const hideUnchanged = !search.unchanged

  const [events, setEvents] = useState<FleetEvent[]>([])
  const [connected, setConnected] = useState(false)
  // Tracked apart from `connected`, because the two used to be one flag: a
  // controlplane that was down set connected=false, which renders the same
  // "connecting…" badge as the first second of a healthy page, and the table
  // fell through to the first-run empty state. A dead stream read as an idle
  // fleet, which is the opposite of what it is.
  const [failed, setFailed] = useState(false)
  const [paused, setPaused] = useState(false)
  const [confirmingClear, setConfirmingClear] = useState(false)
  const buffered = useRef<FleetEvent[]>([])
  const [bufferedCount, setBufferedCount] = useState(0)
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  // The search box is debounced into the URL rather than held beside it, so
  // there is one source of truth for what is being filtered - the same shape the
  // fleet list uses. 200ms rather than its 300: this filters a list already in
  // memory, so there is no request to spare.
  const [searchInput, setSearchInput] = useState(search.q ?? '')
  const query = useDebouncedValue(searchInput.trim(), 200).toLowerCase()

  // The URL owns the filter, so the box follows history rather than only feeding
  // it: without this, Back could not clear a search.
  useEffect(() => {
    const fromUrl = search.q ?? ''
    setSearchInput((current) => (current.trim() === fromUrl ? current : fromUrl))
  }, [search.q])

  useEffect(() => {
    const fromUrl = search.q ?? ''
    if (searchInput.trim() === fromUrl) return
    // Only push what the box currently holds; a debounced value that has not
    // caught up with the input is stale by definition.
    if (query !== searchInput.trim().toLowerCase()) return
    navigate({
      search: (previous) => ({ ...previous, q: searchInput.trim() || undefined }),
      replace: true,
    })
  }, [query, searchInput, search.q, navigate])

  const { data: agents } = useQuery(agentsQuery())
  const noAgents = agents !== undefined && agents.length === 0

  useEffect(() => {
    const source = new EventSource(api.events.historyUrl(MAX_EVENTS), { withCredentials: true })

    // Arrivals are coalesced into one state update per frame. Each SSE frame
    // used to call setEvents on its own task, so a fleet-wide converge
    // re-rendered the table once per event - two hundred rows and their tooltip
    // trees, hundreds of times in a second. A frame is the finest granularity a
    // reader can perceive anyway, so nothing is lost by batching to it.
    let incoming: FleetEvent[] = []
    let frame = 0
    const flush = () => {
      frame = 0
      if (incoming.length === 0) return
      const batch = incoming
      incoming = []
      setEvents((current) => [...batch, ...current].slice(0, MAX_EVENTS))
    }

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
        // Newest first, matching the list this is about to be spliced onto.
        incoming.unshift(event)
        // A background tab gets no animation frames, so the pending batch is
        // capped at what the tail could hold anyway rather than growing for as
        // long as the tab is hidden.
        if (incoming.length > MAX_EVENTS) incoming.length = MAX_EVENTS
        if (frame === 0) frame = requestAnimationFrame(flush)
      } catch {
        // Ignore keepalive comments and malformed frames.
      }
    }

    return () => {
      if (frame !== 0) cancelAnimationFrame(frame)
      source.close()
    }
  }, [])

  function resume() {
    setEvents((current) => [...buffered.current, ...current].slice(0, MAX_EVENTS))
    buffered.current = []
    setBufferedCount(0)
    setPaused(false)
  }

  // Clearing empties the buffer as well as the list.
  //
  // It used to be `setEvents([])` alone, so pausing, letting events accumulate,
  // clearing and then resuming spliced the buffer back in and refilled the table
  // with the events that had just been cleared. There is also no undo and no
  // refetch - history only replays on a fresh connection - which is why this is
  // behind a confirmation and the button says "clear view" rather than "clear".
  function clearTail() {
    setEvents([])
    buffered.current = []
    setBufferedCount(0)
  }

  const unchangedCount = useMemo(() => events.filter(isNoopEvent).length, [events])
  const visible = useMemo(
    () => (hideUnchanged ? events.filter((event) => !isNoopEvent(event)) : events),
    [events, hideUnchanged],
  )

  // The free-text filter runs before the category one, so the chip counts are
  // counts within the search rather than counts that contradict it.
  //
  // It matches the three things an operator actually types during an incident:
  // the host ("what happened to web-07"), the event type, and the detail line
  // ("which beacons mention nginx"). The agent and detail columns are the two an
  // operator scans, and until now neither was filterable at all - this was the
  // only list in the console with no free-text box.
  const matched = useMemo(() => {
    if (query === '') return visible
    return visible.filter(
      (event) =>
        (event.agent_id ?? '').toLowerCase().includes(query) ||
        `${event.category}.${event.name}`.toLowerCase().includes(query) ||
        describe(event).toLowerCase().includes(query),
    )
  }, [visible, query])

  const counts = useMemo(() => {
    const byCategory: Record<string, number> = {}
    for (const event of matched) byCategory[event.category] = (byCategory[event.category] ?? 0) + 1
    return byCategory
  }, [matched])

  const shown = useMemo(
    () => (category === 'all' ? matched : matched.filter((e) => e.category === category)),
    [matched, category],
  )

  const hasFilter = category !== 'all' || query !== ''
  // history=200 replays before the live tail, so the first paint of a healthy
  // page has no events either: skeletons rather than "waiting for events",
  // which would flash the first-run state at every operator who opens the page.
  const connecting = !connected && !failed && events.length === 0

  const setCategory = (value: string) =>
    navigate({
      search: (previous) => ({ ...previous, category: value === 'all' ? undefined : value }),
    })
  const toggleUnchanged = () =>
    navigate({
      search: (previous) => ({ ...previous, unchanged: hideUnchanged ? true : undefined }),
    })

  // The open event is an id in the URL rather than a held object. The tail holds
  // only the most recent MAX_EVENTS and history is replayed rather than
  // queryable, so a link to an event that has since scrolled out opens the page
  // with no dialog - honest, and better than a dialog that cannot be filled.
  const selected = search.event ? (events.find((e) => e.id === search.event) ?? null) : null
  const openEvent = useCallback(
    (id: string | undefined) => navigate({ search: (previous) => ({ ...previous, event: id }) }),
    [navigate],
  )

  // The event cell holds the real control, the same split RowLink makes in
  // components/List.tsx: the keyboard and screen-reader path is that link, and
  // the row click stays a mouse convenience. A click that landed on a control of
  // its own is left to it rather than opening the dialog twice.
  const openFromRow = useCallback(
    (clicked: MouseEvent<HTMLTableRowElement>, event: FleetEvent) => {
      if (clicked.metaKey || clicked.ctrlKey || clicked.shiftKey || clicked.altKey) return
      if (clicked.target instanceof HTMLElement) {
        const control = clicked.target.closest('a,button')
        // Mirrors RowLink's guard, including its exemption: a hint trigger marked
        // passthrough wraps the row's own content rather than being a control of
        // its own, so the detail column keeps both its tooltip and its click.
        if (control && !control.hasAttribute('data-hint-passthrough')) return
      }
      openEvent(event.id)
    },
    [openEvent],
  )

  return (
    <div>
      {/* The count is what is on screen, not what survived the hide-unchanged
          filter: it was `visible.length` while the table rendered `shown`, so
          picking "beacon" left a pill reading 173 above four rows. The wider
          figure moves into the description, in the same "{n} of {m} shown"
          phrasing the fleet list uses. */}
      <PageHeader
        title="events"
        count={shown.length}
        description={
          <>
            {hasFilter && `${shown.length} of ${visible.length} shown. `}a live tail of every agent
            lifecycle change, job return, state result, and beacon in this organisation. a{' '}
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
                  onClick={() => setConfirmingClear(true)}
                >
                  <Trash2 aria-hidden />
                  clear view
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                empty this view. the events are not re-fetched: history only replays on a fresh
                connection.
              </TooltipContent>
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

      {/* ListSearch, the same box every other filtered list in the console
          carries. Its own row rather than as children of the search bar: nine
          category chips plus the hide-unchanged toggle would squeeze the input
          down to nothing on a laptop, and the chips are a second filter rather
          than a modifier of the first. */}
      <ListSearch value={searchInput} onChange={setSearchInput} placeholder="search the tail" />

      {/* Category filter: a converge fleet-wide floods the tail with
          state.result, so narrowing to beacons or job returns is what makes the
          page readable during real activity. */}
      <div
        role="group"
        aria-label="narrow the tail"
        className="mb-3 flex flex-wrap items-center gap-1.5"
      >
        {['all', ...CATEGORIES].map((value) => {
          const count = value === 'all' ? matched.length : (counts[value] ?? 0)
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
          // Through the console's tooltip rather than a native `title`, for the
          // reason written out eighty lines above: `title` is keyboard
          // unreachable and ignores the disable-tooltips preference. This button
          // was the one control on the page still using it.
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={hideUnchanged ? 'secondary' : 'ghost'}
                size="sm"
                className="ml-auto gap-1.5"
                aria-pressed={hideUnchanged}
                onClick={toggleUnchanged}
              >
                <EyeOff aria-hidden className="size-3.5" />
                hide unchanged
                <span className="tabular-nums text-muted-foreground">{unchangedCount}</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {hideUnchanged
                ? 'show the converges that changed nothing'
                : 'hide the converges that changed nothing and failed nothing'}
            </TooltipContent>
          </Tooltip>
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

            {/* Events are arriving and being hidden - by the search, by the
                category, or by hide-unchanged. That is a filter result, not
                emptiness: the first-run copy would be telling an operator how to
                make events happen while they are happening. */}
            {!connecting && !failed && shown.length === 0 && events.length > 0 && (
              <ListNoMatches
                colSpan={COLUMNS}
                label={category === 'all' ? 'events' : `${category} events`}
              />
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

            {shown.map((event) => (
              <EventRow key={event.id} event={event} onOpen={openFromRow} />
            ))}
          </TableBody>
        </Table>
      </ListCard>

      <ConfirmDialog
        open={confirmingClear}
        onOpenChange={setConfirmingClear}
        title="clear the view?"
        description={
          <>
            the {events.length} events held here are dropped, along with anything buffered while
            paused. they are not re-fetched: the controlplane replays history only on a fresh
            connection, so reloading the page is the way back to a full tail.
          </>
        }
        confirmLabel="clear view"
        onConfirm={clearTail}
      />

      <Dialog open={!!selected} onOpenChange={(open) => !open && openEvent(undefined)}>
        <DialogContent className="sm:max-w-5xl">
          {selected && <EventDetail event={selected} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}
