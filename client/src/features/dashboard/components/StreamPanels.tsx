import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Activity, RefreshCw } from 'lucide-react'
import { agentsQuery } from '@/features/agents/queries'
import { parseConvergeSummary } from '@/features/agents/converge'
import { api } from '@/lib/api'
import type { FleetEvent } from '@/lib/api/types'
import { ConvergeTimeline, type ConvergeMark } from '@/components/ConvergeTimeline'
import { DateTooltip } from '@/components/DateTooltip'
import { ListBody } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { admit } from './converge-window'
import { SectionCard } from './SectionCard'

// The two panels on this page whose data is a stream rather than a query, and
// the connection state they share.
//
// Four states, not three, and not the two it started with. `connected` was a
// boolean, so a stream that opened and then dropped fell back to the same
// "connecting…" the page shows before it has ever connected - the one moment
// the badge exists to report was the one it could not express. A third state
// fixed that half and left the other: EventSource fires `onerror` on a first
// failed connection too, and a stream that refused to open kept saying
// "connecting…" for as long as the tab was open, which is a promise that data
// is seconds away from a page that cannot reach the controlplane at all.
//
// So the error is split by whether a frame ever arrived. `dropped` is a stream
// that was working and stopped, which the browser is already retrying;
// `unreachable` is one that never opened. The panels word them differently and
// send the reader to the same place.
export type StreamState = 'connecting' | 'live' | 'dropped' | 'unreachable'

const BADGE: Record<StreamState, { variant: 'secondary' | 'success' | 'error'; label: string }> = {
  connecting: { variant: 'secondary', label: 'connecting…' },
  live: { variant: 'success', label: 'live' },
  dropped: { variant: 'error', label: 'stream dropped' },
  unreachable: { variant: 'error', label: 'no event stream' },
}

// The stream's state as the panel's status pill. `success` rather than the solid
// `default`: healthy is the outcome family's green everywhere else in the
// console, and a stream that is not delivering is an error.
//
// Deliberately not a `role="status"`, which is what the events page's own badge
// carries: there, the rows stay put when a stream drops, so the badge is the
// only thing that changes and has to announce itself. Here the panel body
// changes with it (the tail swaps to an error row, the timeline says the stream
// is unavailable) and ListBody already owns one announcement for the surface -
// a second live region on the same panel would report the same event twice.
function StreamBadge({ state }: { state: StreamState }) {
  const { variant, label } = BADGE[state]

  return (
    <Badge variant={variant} className="gap-1.5">
      {/* The pulse is the second signal for "live", next to the word and the
          green: a wall screen read from across the room sees motion before it
          can read a pill. motion-safe, so a reader who asked for reduced
          motion keeps the word and loses nothing else. */}
      <Activity
        aria-hidden
        className={cn('size-3', state === 'live' && 'motion-safe:animate-pulse')}
      />
      {label}
    </Badge>
  )
}

// The status slot of a stream panel: the badge, and a way back once the stream
// is gone.
//
// The retry is the half these panels never had. A stream that dropped mid-way is
// retried by the browser on its own, but one the controlplane refused outright -
// a 502 from a proxy in front of it, a restart that answered the first request
// with an error - leaves the EventSource closed for good, and the panel said
// "no event stream" until the tab was reloaded. Offered only in the two error
// states, because that is the only time it does anything; and named per panel,
// since two of these can sit on the page at once and a screen reader reading
// "reconnect" twice cannot tell which stream it would reopen.
function StreamStatus({
  state,
  subject,
  onReconnect,
}: {
  state: StreamState
  subject: string
  onReconnect: () => void
}) {
  return (
    <>
      {(state === 'dropped' || state === 'unreachable') && (
        <Button
          variant="outline"
          size="xs"
          aria-label={`reconnect ${subject}`}
          onClick={onReconnect}
        >
          <RefreshCw aria-hidden />
          reconnect
        </Button>
      )}
      <StreamBadge state={state} />
    </>
  )
}

// One SSE subscription, its connection state, and the frames it delivers.
//
// Both panels below had a copy of this effect. They still differ in what they
// do with a frame - one keeps a tail, the other builds a timeline - but the
// connection, the JSON parse, the ignored keepalives and the teardown are one
// thing, and the four-state reading above is only worth having once.
//
// `reconnect` tears the connection down and opens a fresh one, by bumping the
// attempt the effect is keyed on. Whether the stream has ever opened is kept
// across attempts, so a stream that worked, dropped, and then refused the retry
// still reads as "dropped" rather than as one that was never there.
function useFleetStream(
  url: string,
  onFrame: (event: FleetEvent) => void,
): { state: StreamState; reconnect: () => void } {
  const [state, setState] = useState<StreamState>('connecting')
  const [attempt, setAttempt] = useState(0)
  const opened = useRef(false)
  // The frame handler goes through a ref so the effect's only dependency is the
  // url. Listing the callback instead reconnects the EventSource on every
  // render of the panel around it - and this page re-renders every ten seconds
  // off its own polling queries, so the stream would be torn down and, for the
  // history endpoint, replay its whole backlog, before it ever delivered a live
  // frame. Assigned during render as `features/events/views/View.tsx` does with
  // its paused ref.
  const handler = useRef(onFrame)
  handler.current = onFrame

  useEffect(() => {
    const source = new EventSource(url, { withCredentials: true })
    source.onopen = () => {
      opened.current = true
      setState('live')
    }
    source.onerror = () => setState(opened.current ? 'dropped' : 'unreachable')
    source.onmessage = (message) => {
      try {
        handler.current(JSON.parse(message.data) as FleetEvent)
      } catch {
        // Ignore keepalive comments and malformed frames.
      }
    }
    return () => source.close()
  }, [url, attempt])

  const reconnect = useCallback(() => {
    setState('connecting')
    setAttempt((current) => current + 1)
  }, [])

  return { state, reconnect }
}

// Coalesces a burst of frames into one render.
//
// Every SSE message is a task of its own, so React cannot batch two of them: a
// setState per frame was a render per frame. The history endpoint replays up to
// five hundred events the moment it connects, which was up to five hundred
// renders of the converge timeline (each laying out every lane) inside the
// first second of the page, and a busy fleet's live tail did the same for as
// long as the tab stayed open. The panels now keep their reading in a ref, which
// a frame updates for free, and call the function this returns to have it
// committed - once per animation frame, however many frames arrived in it.
//
// requestAnimationFrame rather than a timer: there is no point rendering more
// often than the screen paints, and a hidden tab does not paint at all, so a
// dashboard left open in a background tab stops rendering until it is looked at
// again. The refs it reads are bounded by the panels, so nothing piles up while
// it waits.
function useFrameFlush(flush: () => void): () => void {
  const latest = useRef(flush)
  latest.current = flush
  const pending = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (pending.current !== null) cancelFrame(pending.current)
      // Reset, not just cancelled: StrictMode runs this cleanup and then the
      // component carries on, and a stale handle would read as a flush still
      // queued and swallow every frame after it.
      pending.current = null
    },
    [],
  )

  return useCallback(() => {
    if (pending.current !== null) return
    pending.current = requestFrame(() => {
      pending.current = null
      latest.current()
    })
  }, [])
}

// requestAnimationFrame where there is one, a 16ms timer where there is not
// (a test environment, a worker), so the panels never have to ask.
const requestFrame = (callback: () => void): number =>
  typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(callback)
    : (setTimeout(callback, 16) as unknown as number)

const cancelFrame = (handle: number) =>
  typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(handle) : clearTimeout(handle)

// time, event, agent.
const EVENT_COLUMNS = 3

// How many of the latest events the feed keeps.
const TAIL = 6

// A live tail of the most recent fleet events, subscribing to the same SSE stream
// as the events page but keeping only the last few for an at-a-glance feed.
export function EventsFeed() {
  const [events, setEvents] = useState<FleetEvent[]>([])
  // The tail as the stream has it, ahead of the one React last rendered; see
  // useFrameFlush. Bounded at six like the rendered one, so a tab that is not
  // painting holds six events, not every event since it was hidden.
  const tail = useRef<FleetEvent[]>([])
  const commit = useFrameFlush(() => setEvents(tail.current))
  const { state: stream, reconnect } = useFleetStream(api.events.streamUrl, (event) => {
    tail.current = [event, ...tail.current].slice(0, TAIL)
    commit()
  })
  // Already in cache from the page around this component: the feed's agent
  // column carried raw uuids while the converge timeline on the same screen
  // named the same hosts, so two panels a hand's width apart disagreed about
  // what an agent is called.
  const { data: agents } = useQuery(agentsQuery())
  const names = useMemo(
    () => new Map((agents ?? []).map((agent) => [agent.id, agent.name])),
    [agents],
  )

  // The states are qualified by `events.length === 0`, which is the escape
  // hatch ListBody documents for exactly this: its branch is exclusive, so an
  // unqualified `isError` would throw away the tail an operator is reading the
  // moment a poll-length gap in the stream is reported. A stream that drops
  // with events in hand keeps them and says so in the badge; one that drops
  // with nothing says what failed, because "waiting for events…" on a dead
  // stream is the page claiming a quiet fleet.
  const waiting = events.length === 0
  const state = {
    isPending: waiting && stream === 'connecting',
    isError: waiting && (stream === 'dropped' || stream === 'unreachable'),
  }

  return (
    <SectionCard
      title="events"
      to="/events"
      status={<StreamStatus state={stream} subject="the events feed" onReconnect={reconnect} />}
    >
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>time</TableHead>
            <TableHead>event</TableHead>
            <TableHead className="text-right">agent</TableHead>
          </TableRow>
        </TableHeader>
        <ListBody
          state={state}
          rows={events.length}
          colSpan={EVENT_COLUMNS}
          subject="events"
          label="events"
          skeletonRows={4}
          empty={{
            icon: Activity,
            title: 'waiting for events',
            // <code> rather than the backticks this string carried, which
            // rendered as literal backtick characters on the page.
            hint: (
              <>
                agent lifecycle, job returns, state results and beacons appear here as they happen.
                a converge or a <code>konfig run</code> fills this immediately.
              </>
            ),
          }}
        >
          {events.map((event) => (
            <TableRow key={event.id}>
              {/* The shared DateTooltip rather than toLocaleTimeString: the
                  events page a click away reads "3m ago" with the zoned instant
                  on hover, and a bare "14:03:11" here was the one timestamp on
                  the dashboard with no zone and no tooltip - on a panel whose
                  rows an operator correlates against a log. */}
              <TableCell className="tabular-nums text-muted-foreground">
                <DateTooltip date={event.timestamp} />
              </TableCell>
              <TableCell>
                {/* data-verbatim: a badge is chrome, so index.css lowercases
                    it, and the category and name are the controlplane's words
                    rather than ours. They arrive lowercase today; the attribute
                    is what keeps the page reporting what it was told the day
                    one of them does not.

                    shape="block" (§3.2): this is a data-bearing chip, not a
                    status word. `state.converge_dispatch_acknowledged` is a
                    38-character pill, and under `pill`'s nowrap + w-fit it held
                    the middle column at max-content and pushed the agent column
                    past the card's overflow-hidden edge - the hostnames read
                    "web-e" and "db-primary-rep" in the narrow render. `block`
                    caps it at the cell and lets it wrap instead. */}
                <Badge data-verbatim shape="block" variant="secondary">
                  {event.category}.{event.name}
                </Badge>
              </TableCell>
              {/* Fleet-wide events carry no agent, and under a column header a
                  blank cell reads as a rendering fault. An id is only shown for
                  an agent that has since been deregistered, which is the one
                  case there is no name left to print. */}
              {/* whitespace-normal + break-words: the value is a hostname or,
                  for a deregistered agent, a uuid, and TableCell's nowrap held
                  both at full width against a column that had already run out
                  of card. break-words breaks the hostname at its own hyphens
                  first and splits the uuid only when it must. */}
              <TableCell className="whitespace-normal break-words text-right text-muted-foreground">
                {event.agent_id ? (
                  (names.get(event.agent_id) ?? event.agent_id)
                ) : (
                  <>
                    {/* Same pair the events page's agent column carries: the
                        dash for the eye, the fact for a screen reader, which
                        would otherwise read out "dash" in a column of hosts. */}
                    <span aria-hidden className="text-muted-foreground/40">
                      —
                    </span>
                    <span className="sr-only">no agent; emitted by the controlplane</span>
                  </>
                )}
              </TableCell>
            </TableRow>
          ))}
        </ListBody>
      </Table>
    </SectionCard>
  )
}

const HISTORY_EVENTS = 500
const MAX_MARKS = 200

// What the timeline says in place of lanes, per stream state. The empty rails
// are drawn either way (see ConvergeTimeline), so this one line is the whole
// difference between "nothing has converged yet", "we have not asked yet" and
// "we cannot ask" - three readings that were one sentence before, on the panel
// whose silence looks most like a healthy fleet.
const TIMELINE_MESSAGE: Record<StreamState, string> = {
  connecting: 'connecting to the event stream…',
  live: 'waiting for converge activity…',
  dropped: 'the event stream dropped; converge activity resumes when it reconnects.',
  unreachable: 'converge activity could not be loaded; the request to the controlplane failed.',
}

// Fleet-wide converge activity from the events stream: each state/result event
// carries its converge report, so we replay recent history and lay every run out
// on a real time axis, one lane per agent.
//
// Cheap: one SSE connection, no extra fetches. Deduped by event id so a stream
// reconnect (which replays history) does not double-count. Fleet-wide events
// carry no agent and are skipped - a converge always belongs to a host, and
// there is no lane to put an unattributed one in. Fast-path no-op converges
// carry no summary line and are skipped by the parser.
export function ConvergeHistory() {
  const [marks, setMarks] = useState<ConvergeMark[]>([])
  // Held outside React state because they are the stream's own bookkeeping, not
  // a reading: the set dedupes replays and the array is the newest MAX_MARKS
  // marks in time order, which is what gets rendered. Both are bounded to that
  // window (see `admit`). Both survive StrictMode's double-invoke of the effect
  // below by belonging to the component rather than to the connection.
  const seen = useRef(new Set<string>())
  const collected = useRef<ConvergeMark[]>([])
  const commit = useFrameFlush(() => setMarks(collected.current.slice()))
  // Already in cache from the page around this component, so this resolves ids
  // to hostnames without a second request.
  const { data: agents } = useQuery(agentsQuery())

  const { state: stream, reconnect } = useFleetStream(
    api.events.historyUrl(HISTORY_EVENTS),
    (event) => {
      if (event.category !== 'state' || event.name !== 'result') return
      if (!event.agent_id || seen.current.has(event.id)) return
      const report = typeof event.data?.result === 'string' ? event.data.result : ''
      const summary = parseConvergeSummary(report)
      if (!summary) return
      const mark: ConvergeMark = {
        id: event.id,
        agent: event.agent_id,
        time: event.timestamp,
        changed: summary.changed,
        failed: summary.failed,
        skipped: summary.skipped,
        unchanged: summary.unchanged,
      }

      if (admit(collected.current, seen.current, mark, MAX_MARKS)) commit()
    },
  )

  // An agent id down the side of a chart is not something an operator
  // recognises; fall back to the id only when the agent has since been removed.
  const named = useMemo(() => {
    const names = new Map((agents ?? []).map((agent) => [agent.id, agent.name]))
    return marks.map((mark) => ({ ...mark, agent: names.get(mark.agent) ?? mark.agent }))
  }, [marks, agents])

  // Pending only until the first frame: once lanes are drawn, a reconnect must
  // not blank them back to a skeleton.
  const pending = marks.length === 0 && stream === 'connecting'

  return (
    <SectionCard
      title="converge activity"
      status={<StreamStatus state={stream} subject="converge activity" onReconnect={reconnect} />}
      busy={pending}
      bleed={false}
    >
      {/* The timeline is its own skeleton: it draws bare rails and a live time
          axis before anything has reported, which is the loaded layout at the
          loaded height, so nothing moves when the first converge lands. A row
          of grey bars in its place was the alternative and it was worse twice
          over - it said nothing about what was going to appear there, and the
          panel changed shape the moment the stream delivered. What distinguishes
          the states is the line of copy over the rails, plus this one
          announcement for the surface. */}
      {pending && (
        <p role="status" className="sr-only">
          loading converge activity
        </p>
      )}
      <ConvergeTimeline marks={named} emptyMessage={TIMELINE_MESSAGE[stream]} />
    </SectionCard>
  )
}
