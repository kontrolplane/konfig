import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import type { Agent } from '@/lib/api/types'
import { View } from './views/View'
import { agentKeys } from '@/features/agents/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The events page has four ways to show an empty table and they are four
// different facts: still connecting, the stream dropped, the filter hid
// everything, and nothing has happened yet. Three of them used to collapse into
// the fourth - a controlplane that was down set `connected` false, which renders
// the same badge as the first second of a healthy page, and the table fell
// through to "waiting for events". A dead stream read as an idle fleet.
//
// What this file can reach is the first paint, which is the one an operator sees
// on every navigation to the page. The stream's own states cannot be reached
// from here at all: `failed` and `connected` are set by EventSource handlers
// installed in an effect, and effects do not run in a string render. Those are
// left to the skipped case at the bottom, which names what would be needed.

const host = (id: string): Agent =>
  ({ id, name: id, status: 'online', last_seen: '2026-08-26T08:00:00Z', facts: {} }) as Agent

async function render(fleet: Agent[]): Promise<{ markup: string; body: string }> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(agentKeys.all, fleet)

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/events', component: View }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents/$agentId' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/automation' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/documentation' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/access/organisation' }),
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

  // A thrown render becomes an empty string inside the router's boundary, which
  // contains none of the copy asserted against below.
  expect(markup.length).toBeGreaterThan(1000)

  return {
    markup,
    body: markup
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;|&rsquo;|&#8217;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' '),
  }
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
})

// A stream that dropped is not a quiet fleet, and the copy has to send an
// operator to the controlplane rather than to their konfig.hcl.
//
// Unreachable from a string render: `failed` is set by the EventSource `onerror`
// handler, installed in an effect that renderToStaticMarkup never runs, so the
// page is permanently on its first paint here. Reaching it needs a DOM and a
// stub EventSource - a jsdom dependency the console deliberately does not carry
// - so it is named here rather than silently left out.
describe.skip('the events page when the stream drops', () => {
  it('renders the stream-dropped state rather than the first-run panel', () => {
    // Would assert: 'the event stream dropped' and 'the connection to the
    // controlplane failed', and never 'waiting for events'.
  })
})
