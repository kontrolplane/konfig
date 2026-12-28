import { describe, expect, it } from 'vitest'

import type { FleetEvent } from '@/lib/api/types'
import {
  EMPTY_TAIL,
  feedReading,
  mergeTail,
  reconnectDelay,
  type StreamStatus,
  type Tail,
} from './stream'

// The live feed's decisions, tested where they are made.
//
// None of this can be reached through a render: the connection is an effect,
// and there is no DOM here to open an EventSource in. So the three things the
// page gets wrong when they are wrong - how long it waits before asking again,
// what happens to an event it is handed twice, and which of §1's readings an
// empty table is in - are pure functions, and this is where they are pinned.

const ev = (id: string, category = 'state'): FleetEvent => ({
  id,
  category,
  name: 'result',
  agent_id: 'web-01',
  timestamp: '2026-08-26T08:00:00Z',
  data: {},
})

describe('the reconnect backoff', () => {
  // EventSource's own retry is a fixed ~3s timer, and for a response that was
  // not a 2xx there is no retry at all. Owning it means one path, and a
  // controlplane that is down being asked less often as the outage goes on
  // rather than twenty times a minute for as long as the tab is open.
  it('doubles from a second', () => {
    expect(reconnectDelay(1)).toBe(1_000)
    expect(reconnectDelay(2)).toBe(2_000)
    expect(reconnectDelay(3)).toBe(4_000)
  })

  it('stops doubling at half a minute', () => {
    expect(reconnectDelay(6)).toBe(30_000)
    expect(reconnectDelay(40)).toBe(30_000)
  })

  // A caller that has not counted an attempt yet must not be handed a delay of
  // half a millisecond, which is the retry loop with no backoff at all.
  it('never waits less than the first step', () => {
    expect(reconnectDelay(0)).toBe(1_000)
  })
})

describe('folding arrivals into the tail', () => {
  it('keeps the newest first', () => {
    const tail = mergeTail(EMPTY_TAIL, { events: [ev('b'), ev('a')], dropped: 0 })

    expect(tail.events.map((event) => event.id)).toEqual(['b', 'a'])
    expect(tail.dropped).toBe(0)
  })

  // Every reconnect re-requests history=200, because a stream that was down has
  // a gap only the replay can fill. The overlap with what is already held is
  // therefore not an edge case, it is every reconnect - and rendered, a repeat
  // is two rows carrying one React key.
  it('drops an event it has already been given', () => {
    const first = mergeTail(EMPTY_TAIL, { events: [ev('b'), ev('a')], dropped: 0 })
    const replayed = mergeTail(first, { events: [ev('c'), ev('b'), ev('a')], dropped: 0 })

    expect(replayed.events.map((event) => event.id)).toEqual(['c', 'b', 'a'])
  })

  // ...including inside one batch, since the controlplane's own comment allows
  // the window between the replay and the live subscription to repeat an event.
  it('drops a repeat inside one batch', () => {
    const tail = mergeTail(EMPTY_TAIL, { events: [ev('a'), ev('a')], dropped: 0 })

    expect(tail.events).toHaveLength(1)
  })

  // Nothing new and nothing lost is the same tail, by identity: the arrival
  // handler runs on a keepalive-frequency timer, and a new array every time is
  // a re-render of a two-hundred-row table for no change.
  it('answers with the same tail when there is nothing to add', () => {
    const tail = mergeTail(EMPTY_TAIL, { events: [ev('a')], dropped: 0 })

    expect(mergeTail(tail, { events: [ev('a')], dropped: 0 })).toBe(tail)
  })

  // The tail is a tail, and what falls off it has to be counted. A busy fleet
  // overruns two hundred events in seconds, and a feed that has quietly
  // discarded four hundred of them looks exactly as complete as one that has
  // not - on the page an operator is watching for one specific event.
  it('counts what it discards to stay a tail', () => {
    const tail = mergeTail(EMPTY_TAIL, { events: [ev('c'), ev('b'), ev('a')], dropped: 0 }, 2)

    expect(tail.events.map((event) => event.id)).toEqual(['c', 'b'])
    expect(tail.dropped).toBe(1)
  })

  it('carries a count from the pause buffer as well as its own', () => {
    const held = mergeTail(EMPTY_TAIL, { events: [ev('d'), ev('c')], dropped: 5 }, 2)
    const tail = mergeTail({ events: [ev('a')], dropped: 2 }, held, 2)

    // 2 already dropped, 5 dropped from the buffer, and one more pushed out by
    // the merge itself.
    expect(tail.dropped).toBe(8)
    expect(tail.events.map((event) => event.id)).toEqual(['d', 'c'])
  })

  // A burst larger than the tail is cut before it is copied, and the cut must
  // count exactly what the full copy-then-slice did: every new event past the
  // capacity and every held one it pushes out, and none of the repeats.
  it('counts a burst bigger than the tail, and not its repeats', () => {
    const held: Tail = { events: [ev('b'), ev('a')], dropped: 1 }
    const burst = { events: [ev('f'), ev('e'), ev('d'), ev('e'), ev('c'), ev('b')], dropped: 0 }
    const tail = mergeTail(held, burst, 3)

    expect(tail.events.map((event) => event.id)).toEqual(['f', 'e', 'd'])
    // 1 already dropped, `c` past the capacity, and `b` and `a` pushed out.
    expect(tail.dropped).toBe(4)
  })

  it('keeps as much of the held tail as there is room for', () => {
    const tail = mergeTail(
      { events: [ev('b'), ev('a')], dropped: 0 },
      { events: [ev('c')], dropped: 0 },
      2,
    )

    expect(tail.events.map((event) => event.id)).toEqual(['c', 'b'])
    expect(tail.dropped).toBe(1)
  })
})

const STATUSES: StreamStatus[] = ['connecting', 'replaying', 'live', 'reconnecting']

describe('which reading the feed is in', () => {
  const feed = (over: Partial<Parameters<typeof feedReading>[0]> = {}) =>
    feedReading({
      status: 'live',
      everOpened: true,
      rows: 0,
      total: 0,
      filtered: false,
      ...over,
    })

  it('is loading while the stream has not finished opening', () => {
    expect(feed({ status: 'connecting', everOpened: false })).toBe('loading')
    // Open, and the history replay is still on its way. A skeleton, not the
    // first-run panel: `onopen` fires on the response headers, which is before
    // the first replayed event arrives.
    expect(feed({ status: 'replaying' })).toBe('loading')
  })

  // The error reading, and it is not the empty one. An empty list sends an
  // operator to their konfig.hcl; this has to send them to the controlplane.
  it('is unreachable when the controlplane never answered', () => {
    expect(feed({ status: 'reconnecting', everOpened: false })).toBe('unreachable')
  })

  // ...and a stream that answered and then stopped is a third thing again. Same
  // empty table, different fact, different sentence.
  it('tells a stream that never opened apart from one that dropped', () => {
    const never = feed({ status: 'reconnecting', everOpened: false })
    const dropped = feed({ status: 'reconnecting', everOpened: true })

    expect(never).not.toBe(dropped)
    expect(dropped).toBe('dropped')
  })

  // The failure this whole pass is about. A dead EventSource over a table of
  // events an operator recognises is the most misleading thing this page can
  // render, so the rows stay - they are the fleet's recent history - and the
  // reading stays `events` so the notice beside the table is what says the feed
  // stopped. What it must never become is `quiet`.
  it('keeps the rows when a live stream drops', () => {
    expect(feed({ status: 'reconnecting', rows: 3, total: 3 })).toBe('events')
  })

  it('is quiet only for a live stream with nothing to show', () => {
    expect(feed()).toBe('quiet')
  })

  it('is no-matches when the filters excluded everything that arrived', () => {
    expect(feed({ rows: 0, total: 12, filtered: true })).toBe('no-matches')
  })

  // A filter over an empty tail has excluded nothing, so the page must not
  // claim it has: on arrival the hide-unchanged toggle is already on, and every
  // category count is zero.
  it('is quiet, not no-matches, when a filter is on over an empty tail', () => {
    expect(feed({ rows: 0, total: 0, filtered: true })).toBe('quiet')
  })

  // The sweep, and the reason the cases above are not enough: "nothing is
  // happening" is the one sentence on this page that is a claim about the
  // fleet rather than about the console, and there is exactly one state the
  // page is entitled to make it in.
  it('never claims a quiet fleet unless the stream is live', () => {
    for (const status of STATUSES) {
      for (const everOpened of [true, false]) {
        for (const rows of [0, 3]) {
          for (const total of [0, 3]) {
            for (const filtered of [true, false]) {
              if (rows > total) continue
              const reading = feedReading({ status, everOpened, rows, total, filtered })
              if (reading === 'quiet') {
                expect(status, JSON.stringify({ everOpened, rows, total, filtered })).toBe('live')
              }
            }
          }
        }
      }
    }
  })

  // And the other half of it: a skeleton is only honest while there is nothing
  // held. A table that already has rows must not blank on a reconnect, which is
  // §1's background-refetch rule in the shape this page has it.
  it('never shows a skeleton over events it is already holding', () => {
    for (const status of STATUSES) {
      expect(
        feedReading({ status, everOpened: true, rows: 3, total: 3, filtered: false }),
      ).not.toBe('loading')
    }
  })
})
