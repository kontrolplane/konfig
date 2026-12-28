import { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '@/lib/api'
import type { FleetEvent } from '@/lib/api/types'

// The live feed's connection to the controlplane, and the tail it fills.
//
// This is the one part of the events page that synchronises with something
// outside React (§9), so it lives on its own: the EventSource, its retries and
// the pause buffer are all owned by one effect, and everything the page has to
// *decide* from them - which of the five readings a table should show, how long
// to wait before the next attempt, what happens to an event that arrives twice
// - is a pure function above it that can be tested without a DOM.

// The tail keeps only the most recent events in memory; a live view is not a log.
export const MAX_EVENTS = 200

// How long the page waits for the history replay before it will call a fleet
// quiet.
//
// history=N replays before the live tail, and the controlplane writes the SSE
// preamble, then the replay, then the live subscription (internal/controlplane
// /main.go streamEvents). `onopen` fires on the response headers, which is
// *before* the first replayed event arrives - so treating an open connection as
// "loaded" flashes the first-run panel at every operator who opens the page,
// which is the exact bug features/events/first-paint.test.tsx exists to prevent
// and which it could only catch for the pre-open moment.
//
// A grace window is not the right fix and is the one available: the right fix
// is a sentinel from the controlplane (a named `ready` event after the replay
// loop) which would make this deterministic instead of a guess. Until that
// exists, the first arriving event ends the window early, so the cost is paid
// only by a genuinely quiet fleet - which waits a beat longer to be told it is
// quiet, and is never told it is quiet while two hundred events are in flight.
export const REPLAY_GRACE_MS = 1_500

// Arrivals are coalesced into one state update per window.
//
// A fleet-wide converge delivers the tail's whole capacity in a burst, and each
// SSE frame is its own task, so one setState per frame is two hundred renders
// of a two-hundred-row table on the page an operator opened during an incident.
// 60ms is below the threshold where a feed stops feeling live and above the
// frame budget, so a burst costs one render instead of two hundred.
//
// A timer rather than requestAnimationFrame, which would look like the natural
// fit: rAF does not fire at all in a background tab, and the EventSource keeps
// delivering there, so the inbox would grow without bound for as long as the
// operator was looking at another tab and land as one enormous merge on return.
const FLUSH_MS = 60

const RECONNECT_BASE_MS = 1_000
const RECONNECT_CAP_MS = 30_000

// How long to wait before attempt `attempt` at a stream that failed. Doubling
// from a second, capped at half a minute: a controlplane that is down is not
// helped by being asked twenty times a minute for as long as the tab is open,
// and an operator watching for a converge is not helped by a tail that gives up.
export function reconnectDelay(attempt: number): number {
  const exponential = RECONNECT_BASE_MS * 2 ** Math.max(0, attempt - 1)
  return Math.min(exponential, RECONNECT_CAP_MS)
}

// What the connection is doing. Four states rather than the two flags this page
// carried (`connected` and `failed`), because each of the four is a different
// thing to tell an operator:
//
//   connecting    - no connection has opened yet. The page is loading.
//   replaying     - open, and the history replay is still expected.
//   live          - open, and the tail is current.
//   reconnecting  - it dropped, and another attempt is scheduled.
//
// `everOpened` is tracked beside the status rather than folded into it because
// "it has never answered" and "it answered and then stopped" are the error and
// the stale readings respectively, and collapsing them is what made a dead
// controlplane read as the first second of a healthy page.
export type StreamStatus = 'connecting' | 'replaying' | 'live' | 'reconnecting'

// The events held for display, and how many have been discarded to hold them.
export interface Tail {
  events: FleetEvent[]
  dropped: number
}

export const EMPTY_TAIL: Tail = { events: [], dropped: 0 }

// Fold newly arrived events (newest first, as the tail is held) into a tail.
//
// Two things it has to get right, and both of them are bugs this page had:
//
//   - an event that arrives twice is dropped. Every reconnect re-requests
//     history=200, deliberately - a stream that was down has a gap to fill and
//     the replay is the only thing that fills it - so the overlap with what is
//     already held is not an edge case, it is every reconnect. Rendered, it is
//     two rows with one React key, which reconciles wrongly and warns.
//   - what falls off the end is counted. A busy fleet overruns the tail in
//     seconds, and silently discarding events on the page an operator is
//     watching for one is a misreport: the feed looks complete and is not.
//
// Only what can survive the cut is copied. A burst can hand this thousands of
// events in one batch, and spreading all of them in front of the tail to slice
// two hundred back off allocated the whole burst twice per flush; past `max`
// the new events are deduplicated and counted, which is all the count needs.
export function mergeTail(tail: Tail, incoming: Tail, max = MAX_EVENTS): Tail {
  const seen = new Set<string>()
  for (const event of tail.events) seen.add(event.id)
  const fresh: FleetEvent[] = []
  let surplus = 0
  for (const event of incoming.events) {
    if (seen.has(event.id)) continue
    seen.add(event.id)
    if (fresh.length < max) fresh.push(event)
    else surplus += 1
  }
  if (fresh.length === 0 && surplus === 0 && incoming.dropped === 0) return tail

  const kept = Math.min(tail.events.length, Math.max(0, max - fresh.length))
  const events = kept === 0 ? fresh : fresh.concat(tail.events.slice(0, kept))
  const overflow = surplus + (tail.events.length - kept)
  return { events, dropped: tail.dropped + incoming.dropped + overflow }
}

// Which of the readings in §1 the feed is in. One function, so the table cannot
// be given two of them at once and so the order of the branches is written once.
//
// The order is §1's: pending, then error, then the data, then the two ways of
// having none. The one that is specific to a live feed is `dropped`, and it is
// the whole point of this function - an event table with no rows and a dead
// EventSource behind it looks exactly like a quiet fleet, so an operator
// watching for a converge sees silence and reads it as "nothing is wrong".
export type FeedReading = 'loading' | 'unreachable' | 'dropped' | 'quiet' | 'no-matches' | 'events'

export function feedReading(feed: {
  status: StreamStatus
  everOpened: boolean
  // Rows the page is about to render, after its own filtering.
  rows: number
  // Events held in the tail, before filtering.
  total: number
  // Whether a filter is currently narrowing the tail.
  filtered: boolean
}): FeedReading {
  // Nothing has arrived and the stream has not finished opening. Deliberately
  // not "no data yet": a first paint with rows already in hand (a reconnect
  // that kept its tail) is not a loading page.
  if (feed.total === 0 && (feed.status === 'connecting' || feed.status === 'replaying')) {
    return 'loading'
  }
  // It has never answered, which is the error reading and not an empty fleet:
  // an empty list sends an operator to their konfig.hcl, this sends them to the
  // controlplane.
  if (!feed.everOpened) return 'unreachable'
  // Rows, even stale ones. A dropped stream keeps them - they are the last
  // thing that was true - and says so beside the table rather than replacing
  // the fleet's recent history with a panel.
  if (feed.rows > 0) return 'events'
  // No rows and no live connection: whatever this is, it is not a quiet fleet,
  // and "waiting for events" would be the page waiting for a stream that is not
  // running.
  if (feed.status !== 'live') return 'dropped'
  // The filters excluded everything that did arrive. Not the first-run panel,
  // which would tell an operator how to make events happen while events are
  // arriving and being hidden.
  if (feed.filtered && feed.total > 0) return 'no-matches'
  return 'quiet'
}

export interface EventStream extends Tail {
  status: StreamStatus
  everOpened: boolean
  // How many events are waiting in the pause buffer.
  held: number
  paused: boolean
  pause: () => void
  resume: () => void
  clear: () => void
  reconnect: () => void
}

// useEventStream tails the fleet's event stream.
//
// history=N replays recent events before the live tail, so the page opens with
// context instead of waiting for the next thing to happen. Converges that
// changed nothing are filtered by the page, not here: what arrives is what the
// controlplane sent, and the tail is what the page reads.
//
// While paused the tail keeps arriving into a buffer rather than the list, so
// resuming loses nothing and reading a report is not yanked out from under you.
export function useEventStream(): EventStream {
  const [tail, setTail] = useState<Tail>(EMPTY_TAIL)
  const [status, setStatus] = useState<StreamStatus>('connecting')
  const [everOpened, setEverOpened] = useState(false)
  const [paused, setPaused] = useState(false)
  const [held, setHeld] = useState(0)
  // Bumped by `reconnect`, which is the only way to ask for a connection now
  // rather than when the backoff says so. It is the effect's dependency, so the
  // teardown and the reopen are the effect's own, in the right order, and there
  // is no second code path that can leave two sources open.
  const [generation, setGeneration] = useState(0)

  // Read by the arrival handler, which is installed once per connection.
  //
  // `paused` cannot be a dependency of the effect below: the effect owns the
  // EventSource, so every pause and resume would close the stream and reopen
  // it, re-requesting two hundred history events and losing whatever arrived in
  // the gap - which is the opposite of what pausing is for. The ref is written
  // from the handlers rather than during render, because a render React
  // discards must not be able to move it.
  const pausedRef = useRef(false)
  // What arrived while paused. Held outside the effect so a manual reconnect
  // does not throw the buffer away.
  const bufferRef = useRef<Tail>(EMPTY_TAIL)

  useEffect(() => {
    let source: EventSource | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let grace: ReturnType<typeof setTimeout> | undefined
    let flushing: ReturnType<typeof setTimeout> | undefined
    let inbox: FleetEvent[] = []
    let replaying = false
    let attempt = 0
    // Set by the cleanup, and checked by everything that can run after it. The
    // app renders in StrictMode, which mounts, unmounts and mounts again: the
    // source is closed by the cleanup so no second connection survives, but a
    // retry already on a timer belongs to a closure that is no longer anybody's
    // and must not open one.
    let stopped = false

    function flush() {
      flushing = undefined
      if (inbox.length === 0) return
      // The tail is newest first and frames arrive oldest first, so the batch is
      // reversed rather than each event being unshifted as it lands: a burst of
      // ten thousand frames would otherwise be ten thousand array shifts.
      const batch: Tail = { events: inbox.reverse(), dropped: 0 }
      inbox = []
      if (pausedRef.current) {
        bufferRef.current = mergeTail(bufferRef.current, batch)
        setHeld(bufferRef.current.events.length)
        return
      }
      setTail((current) => mergeTail(current, batch))
    }

    function open() {
      // history on every attempt, not only the first. A stream that was down
      // has a gap in it, and the replay is the only thing that can fill it;
      // mergeTail drops the events that come back twice as a result.
      source = new EventSource(api.events.historyUrl(MAX_EVENTS), { withCredentials: true })

      source.onopen = () => {
        attempt = 0
        replaying = true
        setEverOpened(true)
        setStatus('replaying')
        clearTimeout(grace)
        grace = setTimeout(() => {
          if (stopped) return
          replaying = false
          setStatus((current) => (current === 'replaying' ? 'live' : current))
        }, REPLAY_GRACE_MS)
      }

      source.onmessage = (message) => {
        let event: FleetEvent
        try {
          event = JSON.parse(message.data) as FleetEvent
        } catch {
          // Ignore keepalive comments and malformed frames.
          return
        }
        // The replay is arriving, so the skeleton has done its job. Flipped
        // through a local flag rather than by calling setStatus per frame,
        // which on a two-hundred-event replay is two hundred no-op updates.
        if (replaying) {
          replaying = false
          clearTimeout(grace)
          setStatus('live')
        }
        inbox.push(event)
        flushing ??= setTimeout(flush, FLUSH_MS)
      }

      source.onerror = () => {
        // EventSource's own retry is deliberately not used, in either of the
        // two shapes it comes in. A dropped connection leaves readyState
        // CONNECTING and the browser retries on a fixed ~3s timer that cannot
        // be backed off, so a controlplane that is down is asked twenty times a
        // minute for as long as the tab is open. A response that is not a 2xx -
        // the 500 streamEvents answers when its subscription fails, or the 401
        // of a session that expired while the page was open - leaves readyState
        // CLOSED and the browser never retries at all, which is what the old
        // copy ("the browser keeps retrying, and the tail resumes on its own")
        // was simply wrong about. Closing here and owning the retry makes the
        // two failures one path, with one reading and one backoff, and makes
        // that sentence true again.
        source?.close()
        clearTimeout(grace)
        replaying = false
        attempt += 1
        setStatus('reconnecting')
        retry = setTimeout(() => {
          if (stopped) return
          open()
        }, reconnectDelay(attempt))
      }
    }

    open()

    return () => {
      stopped = true
      clearTimeout(retry)
      clearTimeout(grace)
      clearTimeout(flushing)
      source?.close()
    }
  }, [generation])

  // Stable across renders. They close over refs and state setters only, and a
  // fresh closure per render would hand every control that takes one a new
  // prop on each flush of a busy feed - several times a second.
  const pause = useCallback(() => {
    pausedRef.current = true
    setPaused(true)
  }, [])
  const resume = useCallback(() => {
    const buffered = bufferRef.current
    bufferRef.current = EMPTY_TAIL
    pausedRef.current = false
    setHeld(0)
    setPaused(false)
    setTail((current) => mergeTail(current, buffered))
  }, [])
  const clear = useCallback(() => {
    // The buffer and the dropped count go with it. A count of what fell out
    // of a view that has just been emptied describes nothing the operator can
    // still see, and leaving it on screen would read as events lost from the
    // rows that are there.
    bufferRef.current = EMPTY_TAIL
    setHeld(0)
    setTail(EMPTY_TAIL)
  }, [])
  const reconnect = useCallback(() => setGeneration((current) => current + 1), [])

  return {
    events: tail.events,
    dropped: tail.dropped,
    status,
    everOpened,
    held,
    paused,
    pause,
    resume,
    clear,
    reconnect,
  }
}
