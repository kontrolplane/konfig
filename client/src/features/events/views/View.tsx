import { useCallback, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Pause, Play, RefreshCw, Trash2 } from 'lucide-react'
import { agentsQuery } from '@/features/agents/queries'
import { isNoopEvent } from '@/features/agents/converge'
import type { FleetEvent } from '@/lib/api/types'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/PageHeader'
import { FleetFlow } from '@/components/FleetFlow'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EventDialog } from '@/features/events/components/EventDialog'
import { EventFilters } from '@/features/events/components/EventFilters'
import { EventsTable } from '@/features/events/components/EventsTable'
import { StreamBadge, StreamNotice } from '@/features/events/components/StreamStatus'
import { feedReading, useEventStream } from '@/features/events/stream'

// Whether an event is a converge that changed nothing, remembered per event.
//
// isNoopEvent trims and pattern-matches the event's whole report body, which
// for a `konfig run` is a command's whole stdout - and the page asks it of
// every held event every time the tail moves, which on a busy feed is every
// flush. An event never changes once it has arrived, so the answer is fixed at
// arrival and a WeakMap lets it go when the event falls off the tail.
const quiet = new WeakMap<FleetEvent, boolean>()

function isQuiet(event: FleetEvent): boolean {
  let answer = quiet.get(event)
  if (answer === undefined) {
    answer = isNoopEvent(event)
    quiet.set(event, answer)
  }
  return answer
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
//
// The connection, its retries and the tail are `features/events/stream.ts`, and
// which of §1's readings the table is in is `feedReading` there. Both used to
// live here, as a pair of booleans (`connected`, `failed`) and four inline
// conditions over them, and that is what this page got wrong: there was no
// loading reading and no failure reading at all for the *history* the page opens
// with, so "still connecting", "the controlplane never answered", "the stream
// dropped and these rows are stale" and "the fleet is quiet" were one empty
// table between them. On the page an operator watches during an incident, the
// last of those is the reading the other three were borrowing.
export function View() {
  const [category, setCategory] = useState<string>('all')
  const [hideUnchanged, setHideUnchanged] = useState(true)
  const [selected, setSelected] = useState<FleetEvent | null>(null)
  const feed = useEventStream()
  const events = feed.events

  // The fleet, read only to name the one cause an empty feed can have. `data`
  // rather than the query's flags on purpose: a fleet read that failed leaves
  // this undefined, and `noAgents` stays false, so the page falls back to the
  // reading that claims nothing about the fleet.
  const { data: agents } = useQuery(agentsQuery())
  const noAgents = agents !== undefined && agents.length === 0

  // One pass over the tail for the unchanged count, the rows that survive the
  // toggle and their per-category counts, rather than three. With the toggle
  // off `visible` is the tail itself, so its identity only moves when the tail
  // does.
  const { unchangedCount, visible, counts } = useMemo(() => {
    let unchanged = 0
    const kept: FleetEvent[] = []
    const byCategory: Record<string, number> = {}
    for (const event of events) {
      if (isQuiet(event)) {
        unchanged += 1
        if (hideUnchanged) continue
      }
      kept.push(event)
      byCategory[event.category] = (byCategory[event.category] ?? 0) + 1
    }
    return { unchangedCount: unchanged, visible: hideUnchanged ? kept : events, counts: byCategory }
  }, [events, hideUnchanged])

  // Memoised so the table's rows are the same array across the renders that
  // do not move the tail (a status change, the pause buffer's count).
  const shown = useMemo(
    () => (category === 'all' ? visible : visible.filter((e) => e.category === category)),
    [visible, category],
  )

  // Stable, so the memoised dialog does not re-render - and, while open,
  // re-parse the converge report it is showing - on every flush of the feed.
  const closeDialog = useCallback(() => setSelected(null), [])

  // Whether a filter is currently narrowing the tail, which is what separates
  // "nothing has happened" from "your filters excluded all of it". The
  // hide-unchanged toggle is on by default, so it only counts as a filter when
  // it is actually hiding something.
  const filtered = category !== 'all' || (hideUnchanged && unchangedCount > 0)
  const reading = feedReading({
    status: feed.status,
    everOpened: feed.everOpened,
    rows: shown.length,
    total: events.length,
    filtered,
  })

  return (
    <div>
      <PageHeader
        title="events"
        // What is on screen, not what the tail holds: a count of 40 over a table
        // showing three beacon rows makes the header contradict the list, which
        // is the same complaint the category counts already answer.
        count={shown.length}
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
            {/* Not a live region: while paused this ticks on every flush of a
                busy feed, and the badge beside it already announced the pause.
                toLocaleString because a paused fleet-wide converge reaches the
                thousands, and "3412 held" is harder to read at a glance than
                "3,412 held". */}
            {feed.paused && feed.held > 0 && (
              <span className="text-ui tabular-nums text-muted-foreground">
                {feed.held.toLocaleString()} held
              </span>
            )}
            {/* The explanatory half of each control goes through the console's
                tooltip rather than a native `title`: `title` is keyboard
                unreachable, and it ignores the disable-tooltips preference that
                every other hint in the app honours. */}
            <Tooltip>
              <TooltipTrigger asChild>
                {/* No aria-pressed. The label already swaps between "pause" and
                    "resume", and a toggle whose name changes with its state is
                    read as "resume, toggle button, pressed" - two signals that
                    disagree about what pressing it does. The changing label is
                    the one kept, because it is also what a sighted reader sees. */}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => (feed.paused ? feed.resume() : feed.pause())}
                >
                  {feed.paused ? <Play aria-hidden /> : <Pause aria-hidden />}
                  {feed.paused ? 'resume' : 'pause'}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{feed.paused ? 'resume the tail' : 'pause the tail'}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={events.length === 0}
                  onClick={feed.clear}
                >
                  <Trash2 aria-hidden />
                  clear
                </Button>
              </TooltipTrigger>
              <TooltipContent>clear the events held in this view</TooltipContent>
            </Tooltip>
            {/* Offered only while the stream is down, because that is the only
                time it does anything: the retry is on a backoff that reaches
                half a minute, and an operator who has just fixed the
                controlplane should not have to wait out the wait. */}
            {feed.status === 'reconnecting' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="sm" onClick={feed.reconnect}>
                    <RefreshCw aria-hidden />
                    reconnect
                  </Button>
                </TooltipTrigger>
                <TooltipContent>retry the event stream now</TooltipContent>
              </Tooltip>
            )}
            <StreamBadge status={feed.status} everOpened={feed.everOpened} paused={feed.paused} />
          </div>
        }
      />

      <FleetFlow subject="events" className="mb-6" />

      <EventFilters
        category={category}
        onCategory={setCategory}
        counts={counts}
        total={visible.length}
        unchanged={unchangedCount}
        hideUnchanged={hideUnchanged}
        onHideUnchanged={setHideUnchanged}
      />

      {/* The one reading the table cannot carry itself: rows on screen and no
          stream behind them. The table shows what it was last told, which is
          right - it is the fleet's recent history and an operator is mid-way
          through reading it - but on its own it is indistinguishable from a
          fleet where nothing has happened since. */}
      {reading === 'events' && feed.status !== 'live' && <StreamNotice />}

      <EventsTable
        rows={shown}
        reading={reading}
        // "no beacon events match your search", rather than "no events": the
        // category is the filter that excluded them and naming it is the
        // difference between a fleet with no beacons and a window with none.
        label={category === 'all' ? 'events' : `${category} events`}
        noAgents={noAgents}
        held={events.length}
        dropped={feed.dropped}
        filtered={filtered}
        onSelect={setSelected}
      />

      <EventDialog event={selected} onClose={closeDialog} />
    </div>
  )
}
