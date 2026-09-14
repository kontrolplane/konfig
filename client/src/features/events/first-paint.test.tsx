import { describe, expect, it } from 'vitest'
import type { FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import type { Agent, FleetEvent } from '@/lib/api/types'
import { View } from './views/View'
import { EventsTable } from './components/EventsTable'
import { StreamBadge, StreamNotice } from './components/StreamStatus'
import type { FeedReading, StreamStatus } from './stream'
import { agentKeys } from '@/features/agents/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The events page has five ways to show an empty table and they are five
// different facts: still connecting, the controlplane never answered, the
// stream dropped after it did, the filters hid everything, and nothing has
// happened yet. Four of them used to collapse into the fifth - the page had no
// loading reading and no failure reading at all for the history it opens with,
// and a controlplane that was down set `connected` false, which renders the
// same badge as the first second of a healthy page and falls through to
// "waiting for events". A dead stream read as an idle fleet.
//
// What a string render can reach is the first paint, which is the one an
// operator sees on every navigation to the page. The stream's own states are
// reached the other way round: the connection is a hook that no string render
// runs, so which reading the table is in is decided by `feedReading` (a pure
// function, pinned in stream.test.ts) and handed to the table as a prop. That
// is the whole reason the reading is a value rather than four conditions inside
// the table - it makes every one of the five assertable without a DOM and
// without a stub EventSource.

const host = (id: string): Agent =>
  ({ id, name: id, status: 'online', last_seen: '2026-08-26T08:00:00Z', facts: {} }) as Agent

const event = (over: Partial<FleetEvent> = {}): FleetEvent => ({
  id: 'ev-1',
  category: 'agent',
  name: 'registered',
  agent_id: 'web-01',
  timestamp: '2026-08-26T08:00:00Z',
  data: {},
  ...over,
})

// Every destination the page links to. The router resolves each `to` at render,
// and an unknown one throws into the error boundary - which renders an empty
// string and would quietly satisfy every `not.toContain` below.
const DESTINATIONS = [
  '/agents',
  '/agents/$agentId',
  '/automation',
  '/jobs',
  '/documentation',
  '/access/organisation',
] as const

// Renders one component at /events, inside the providers the page needs.
//
// `floor` is the guard that a thrown render is not being asserted against: a
// render that throws is caught by the router's boundary and comes back as an
// empty string, which contains none of the copy below and would pass half of
// every test here without drawing a page.
async function paint(
  component: FunctionComponent,
  fleet: Agent[] = [],
  floor = 1000,
): Promise<{ markup: string; body: string }> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(agentKeys.all, fleet)

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/events', component }),
      ...DESTINATIONS.map((path) => createRoute({ getParentRoute: () => rootRoute, path })),
    ]),
    history: createMemoryHistory({ initialEntries: ['/events'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  expect(markup.length).toBeGreaterThan(floor)

  return {
    markup,
    body: markup
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;|&rsquo;|&#8217;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' '),
  }
}

const render = (fleet: Agent[]) => paint(View, fleet)

// The table on its own, in one of the readings the feed can be in. Everything
// else is held at the value a first paint would have, so each case differs in
// exactly the thing being asserted.
function table(reading: FeedReading, rows: FleetEvent[] = []) {
  return paint(
    () => (
      <EventsTable
        rows={rows}
        reading={reading}
        label="events"
        noAgents={false}
        held={rows.length}
        dropped={0}
        filtered={reading === 'no-matches'}
        onSelect={() => {}}
      />
    ),
    [],
    400,
  )
}

// The stream's own state is announced by one badge (role=status), and the word
// "live" also appears in the page's description - so the badge is read out of
// the markup by its role rather than looked for anywhere on the page.
function streamBadge(markup: string): string {
  const at = markup.indexOf('role="status"')
  expect(at).toBeGreaterThan(-1)
  return markup
    .slice(at, markup.indexOf('</span>', at))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

describe('the first paint of the events page', () => {
  // history=200 replays before the live tail, so a perfectly healthy page has no
  // events on its first paint either. Showing the first-run panel there flashes
  // "waiting for events" at every operator who opens the page, including the
  // ones about to be handed two hundred of them.
  it('shows skeletons rather than claiming nothing has happened', async () => {
    const { body } = await render([host('web-01')])

    expect(body).not.toContain('waiting for events')
    expect(body).not.toContain('the event stream dropped')
    expect(body).not.toContain('no events match')
  })

  // "connecting…" is the honest badge for a stream that has not opened yet, and
  // it is deliberately not the badge for one that dropped: the whole point of
  // tracking `failed` apart from `connected` is that a permanent "connecting…"
  // is what made a dead controlplane look like the first second of a healthy
  // page.
  it('says it is connecting, not that it is live', async () => {
    const { markup } = await render([host('web-01')])

    expect(streamBadge(markup)).toContain('connecting')
    expect(streamBadge(markup)).not.toContain('live')
    expect(streamBadge(markup)).not.toContain('stream dropped')
  })

  // The tail controls are on screen from the first paint, but the ones with
  // nothing to act on are disabled rather than absent: clearing a view holding
  // no events is a button that does nothing.
  it('offers the tail controls with nothing yet to clear', async () => {
    const { markup, body } = await render([host('web-01')])

    expect(body).toContain('pause')
    expect(body).toContain('clear')
    expect(markup).toContain('disabled')
  })

  // The category filter counts what is visible, and on the first paint that is
  // nothing. Zeroes are right here - they count rows on screen, not events that
  // ever happened - so this pins that the page is filtering an empty tail rather
  // than reporting an empty fleet.
  it('counts every category at zero without saying the fleet is quiet', async () => {
    const { body } = await render([host('web-01')])

    expect(body).toContain('all 0')
    expect(body).not.toContain('waiting for events')
  })

  // The reconnect button is offered only while the stream is down, because that
  // is the only time it does anything - the backoff reaches half a minute, and
  // an operator who has just restarted the controlplane should not have to wait
  // it out. On the first paint the page is connecting, not reconnecting.
  it('does not offer a reconnect while it has not finished connecting', async () => {
    const { body } = await render([host('web-01')])

    expect(body).not.toContain('reconnect')
  })
})

// The five readings, and the only assertion about them that is worth anything:
// that they are five different sentences and never two at once.
//
// Written as a table because it is one promise. A `not.toContain` on its own is
// satisfied by a component that throws (an empty string contains nothing), and
// it is satisfied just as happily by a page that renders the *wrong* one of the
// other four - which is exactly the failure this page had, four times over.
const READINGS: { reading: FeedReading; phrase: string }[] = [
  // The skeleton's own announcement. It is the reading for both "connecting"
  // and "replaying the history": neither has anything to show yet, and a
  // skeleton is the honest shape of a table about to hold two hundred rows.
  { reading: 'loading', phrase: 'loading events' },
  // The controlplane never answered. Names the controlplane and not the
  // operator's konfig.hcl, which is the §1 distinction the whole list-failure
  // suite exists for - and the one this page did not make at all.
  { reading: 'unreachable', phrase: 'events could not be loaded' },
  // It answered, and then stopped. Not a quiet fleet, and not the same sentence
  // as a controlplane that was never there.
  { reading: 'dropped', phrase: 'the event stream dropped' },
  // The genuinely quiet fleet: the only reading allowed to say nothing is
  // happening.
  { reading: 'quiet', phrase: 'waiting for events' },
  // The filters excluded everything that did arrive.
  { reading: 'no-matches', phrase: 'no events match your search' },
]

describe('the five readings of an event table with no rows', () => {
  it.each(READINGS)('$reading says only its own thing', async ({ reading, phrase }) => {
    const { body } = await table(reading)

    expect(body).toContain(phrase)
    for (const other of READINGS) {
      if (other.reading === reading) continue
      expect(body).not.toContain(other.phrase)
    }
  })

  it('renders five distinct tables', async () => {
    const painted = await Promise.all(READINGS.map(({ reading }) => table(reading)))

    expect(new Set(painted.map(({ body }) => body)).size).toBe(READINGS.length)
  })

  // §2: the element whose content is being swapped carries aria-busy, and only
  // while it is actually pending. An error panel or an empty panel under
  // aria-busy reads as a surface still loading, which is the one reading it is
  // not.
  it('marks only the loading table busy', async () => {
    const loading = await table('loading')
    const dropped = await table('dropped')

    expect(loading.markup).toContain('aria-busy="true"')
    expect(dropped.markup).toContain('aria-busy="false"')
  })
})

// A stream that dropped while the table holds rows is the failure mode the
// badge alone cannot carry, and the one an operator loses a converge to: every
// row is real, the newest is minutes old, and a table that has simply stopped
// changing is indistinguishable from a fleet where nothing has happened.
describe('the events page when the stream drops', () => {
  it('keeps the rows and says they are not live', async () => {
    const rows = await table('events', [event({ id: 'ev-9' })])
    const notice = await paint(StreamNotice, [], 200)

    // The rows are still the fleet's recent history, so the table shows them
    // rather than replacing them with a panel.
    expect(rows.body).toContain('agent.registered')
    expect(rows.body).not.toContain('waiting for events')
    expect(rows.body).not.toContain('events could not be loaded')

    // What the notice beside them adds is the fact the table cannot: that
    // nothing new is arriving, and that the console is the thing retrying.
    expect(notice.body).toContain('the event stream dropped')
    expect(notice.body).toContain('nothing new is arriving')
    expect(notice.body).toContain('keeps retrying')
    // Never the first-run copy, which would send an operator to make events
    // happen while the reason they see none is that the page is not being told.
    expect(notice.body).not.toContain('waiting for events')
  })

  // The badge is the persistent indicator, and its four words are four facts.
  // "connecting…" for a stream that dropped is what made a dead controlplane
  // look like the first half-second of a healthy page.
  it.each([
    ['connecting', true, 'connecting'],
    ['replaying', true, 'catching up'],
    ['live', true, 'live'],
    ['reconnecting', true, 'stream dropped'],
    ['reconnecting', false, 'not connected'],
  ] as [StreamStatus, boolean, string][])(
    '%s (opened: %s) announces "%s"',
    async (status, everOpened, word) => {
      const { markup } = await paint(
        () => <StreamBadge status={status} everOpened={everOpened} paused={false} />,
        [],
        50,
      )

      expect(streamBadge(markup)).toContain(word)
    },
  )
})
