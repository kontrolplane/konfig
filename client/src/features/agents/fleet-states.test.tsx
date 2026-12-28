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

import type { Agent, ConvergeSummary } from '@/lib/api/types'
import { View as AgentList } from './views/View'
import { agentKeys, agentsQuery } from './queries'
import { fileKeys } from '@/features/files/queries'
import { patchKeys } from '@/features/patch/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The fleet list has three ways to show nothing, and they mean three different
// things: nobody has enrolled, your filter excluded everyone, and we could not
// ask. They used to be one hand-rolled block copied three times, and the copies
// had drifted - so the page's answer to "where are my agents" depended on which
// branch happened to win.
//
// Five states, then, not three: the two above plus a first load that has not
// answered yet and a fleet held from the last poll that succeeded. The whole
// point is that they are *distinguishable*, so most of what is asserted below
// is that two renders differ - a component that throws renders as the empty
// string, and an empty string satisfies every `not.toContain` there is.
//
// This page is the only list in the console whose filter lives in the URL rather
// than in component state, which is what makes the filtered case reachable from
// a string render at all: the filter is a query string, so it can be set by
// navigating rather than by typing.

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it means to retry it. Without this the error cases
// below render as skeletons and assert nothing.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const host = (id: string, status: string, facts: Record<string, string> = {}): Agent =>
  ({ id, name: id, status, last_seen: '2026-08-26T08:00:00Z', facts }) as Agent

const summary = (counts: Partial<ConvergeSummary>): ConvergeSummary =>
  ({ changed: 0, managed: 0, not_applied: 0, converged_at: null, ...counts }) as ConvergeSummary

// What the fleet read is doing, which is four things and not two.
//
// 'stale' is the one worth naming: a query that has data *and* isError, which is
// what one dropped poll on a ten-second interval leaves behind. The page used to
// render the error panel and the full fleet together in that case, because the
// rows were never gated on isError - two contradictory answers to "where are my
// agents", side by side.
type FleetState = Agent[] | 'failed' | 'pending' | { stale: Agent[] }

interface Reads {
  // The converge roll-up, which is a second request: 'pending' leaves it
  // unseeded, 'failed' rejects it, and a record seeds it. A fleet cached by the
  // dashboard renders before this answers, so 'pending' is a real state and not
  // a contrivance.
  summary?: Record<string, ConvergeSummary> | 'pending' | 'failed'
}

// The list reads its search params through `agentsRoute.useSearch()`, which
// resolves by route id - so the tree has to mirror the real one's shape: the
// pathless `app` layout route with `/agents` beneath it.
async function render(
  fleet: FleetState,
  search = '',
  reads: Reads = {},
): Promise<{ markup: string; body: string }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  if (reads.summary === 'failed') {
    await client.prefetchQuery({
      queryKey: agentKeys.summary(),
      queryFn: () => Promise.reject(new Error('the converge roll-up is unreachable')),
    })
  } else if (reads.summary !== 'pending') {
    client.setQueryData(agentKeys.summary(), reads.summary ?? {})
  }
  client.setQueryData(fileKeys.gitSource, null)
  client.setQueryData(patchKeys.vulnerabilities(undefined), {
    enabled: false,
    inventoried_hosts: 0,
    total_hosts: 0,
    vulnerabilities: [],
  })

  if (fleet === 'failed') {
    await client.prefetchQuery({
      ...agentsQuery(),
      queryFn: () => Promise.reject(new Error('the control plane is unreachable')),
    })
  } else if (Array.isArray(fleet)) {
    client.setQueryData(agentKeys.all, fleet)
  } else if (fleet !== 'pending') {
    // Data first, then a rejected fetch over the top of it: the cache lands
    // exactly where a poll that dropped leaves it - status error, data intact -
    // rather than in a hand-assembled lookalike that could not occur.
    client.setQueryData(agentKeys.all, fleet.stale)
    await client.prefetchQuery({
      ...agentsQuery(),
      queryFn: () => Promise.reject(new Error('the control plane is unreachable')),
    })
  }

  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        createRoute({
          getParentRoute: () => appRoute,
          path: '/agents',
          component: AgentList,
          validateSearch: (raw: Record<string, unknown>) => raw,
        }),
        createRoute({ getParentRoute: () => appRoute, path: '/agents/$agentId' }),
        createRoute({ getParentRoute: () => appRoute, path: '/profiles' }),
        createRoute({ getParentRoute: () => appRoute, path: '/events' }),
        createRoute({ getParentRoute: () => appRoute, path: '/documentation' }),
        createRoute({ getParentRoute: () => appRoute, path: '/patch' }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents${search}`] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )

  // A thrown render is swallowed by the router's boundary and becomes an empty
  // string, which satisfies every negative assertion below against no page. The
  // loading state is genuinely the smallest page here - a header and four bars -
  // so its floor is lower, and low enough to still catch nothing at all.
  expect(markup.length).toBeGreaterThan(fleet === 'pending' ? 400 : 1000)

  return {
    markup,
    body: markup
      .replace(/<[^>]+>/g, ' ')
      .replace(/&#x27;|&rsquo;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' '),
  }
}

describe('a fleet list with nothing on it', () => {
  // An unreachable control plane telling an operator to `make stack.up` is the
  // console diagnosing the wrong machine.
  it('says the request failed rather than that no agent has enrolled', async () => {
    const { body } = await render('failed')

    expect(body).toContain('could not load agents')
    expect(body).toContain('the request to the controlplane failed')
    expect(body).not.toContain('no agents yet')
    expect(body).not.toContain('no agents match your filters')
  })

  // The poll re-asks on its own, but the operator who just brought the
  // controlplane back should not have to wait out the interval to see it.
  it('offers a retry on the error panel and nowhere else', async () => {
    const failed = await render('failed')
    expect(failed.body).toContain('try again')

    const empty = await render([])
    expect(empty.body).not.toContain('try again')
  })

  it('tells a genuinely empty fleet how an agent gets here', async () => {
    const { body } = await render([])

    expect(body).toContain('no agents yet')
    expect(body).toContain('make stack.up')
    expect(body).not.toContain('could not load agents')
  })

  // The case the URL filter makes reachable. A status filter that excludes the
  // whole fleet is the operator's own doing, and the way out of it is the filter
  // - not enrolling a machine, and not the controlplane.
  it('says the filter excluded everyone when a filter is what emptied it', async () => {
    const { body } = await render([host('web-01', 'online')], '?status=offline')

    expect(body).toContain('no agents match your filters')
    expect(body).toContain('clear the search')
    expect(body).not.toContain('no agents yet')
    expect(body).not.toContain('could not load agents')
  })

  // Same fleet, same emptiness, from the search box rather than the status
  // select: the two filters have to reach the same reading, since an operator
  // who typed a hostname that matches nothing is in the same position.
  it('reaches the same reading from a search that matches nothing', async () => {
    const { body } = await render([host('web-01', 'online')], '?q=nothing-like-this')

    expect(body).toContain('no agents match your filters')
    expect(body).not.toContain('no agents yet')
  })

  // A filter that excluded everything still leaves the way out on screen. This
  // was the bug the toolbar gate had: hiding the controls once the list was
  // empty took the clear-filters link with them, so the only escape from a
  // filter showing nothing was editing the URL.
  it('keeps the filter controls reachable when the filter is what emptied the list', async () => {
    const { body, markup } = await render([host('web-01', 'online')], '?status=offline')

    expect(body).toContain('clear filters')
    // The search box is an input, so its label is an attribute rather than text
    // on the page: asserted against the markup, since text() strips it.
    expect(markup).toContain('search agents')
  })

  // ...and offers no filter controls at all for a fleet that has never had a
  // member. A search box over nothing is a control with nothing to do.
  it('offers no filter controls for a fleet nobody has joined', async () => {
    const { body, markup } = await render([])

    expect(body).not.toContain('clear filters')
    expect(markup).not.toContain('search agents')
  })
})

// The header count is what is on screen; the fleet total is context beside it.
// A pill reading 400 above three rows makes the header contradict the list, and
// on a filtered page that contradiction is the page's own doing.
describe('the fleet list header', () => {
  it('counts the rows shown and says what they are out of', async () => {
    const { body } = await render(
      [host('web-01', 'online'), host('web-02', 'offline'), host('db-01', 'offline')],
      '?status=offline',
    )

    expect(body).toContain('2 of 3 shown')
  })

  it('drops the qualifier when nothing is filtered', async () => {
    const { body } = await render([host('web-01', 'online')])

    expect(body).toContain('every machine registered with the controlplane')
    expect(body).not.toContain('shown;')
  })
})

// The two states the page did not have a reading for, and they are the two an
// operator meets most often: a first load in flight, and a poll that dropped.
describe('a fleet list that has not answered yet', () => {
  // The page branched on v5's `isLoading`, which is `isPending && isFetching` -
  // so a query that is pending but *not* fetching (a paused fetch on an offline
  // laptop) left it false with no data at all, and the branch fell through to
  // the first-run panel. The console told an operator with no network that no
  // machine had ever enrolled.
  it('says it is loading rather than that no agent has enrolled', async () => {
    const { body, markup } = await render('pending')

    expect(body).toContain('loading agents')
    expect(markup).toContain('aria-busy="true"')
    expect(body).not.toContain('no agents yet')
    expect(body).not.toContain('could not load agents')
    expect(body).not.toContain('no agents match your filters')
  })

  // The assertion that matters, since the three strings above are also absent
  // from a page that failed to render at all.
  it('is a different page from an empty fleet and from a failed one', async () => {
    const [pending, empty, failed] = await Promise.all([
      render('pending'),
      render([]),
      render('failed'),
    ])

    expect(new Set([pending.markup, empty.markup, failed.markup]).size).toBe(3)
  })

  // The skeletons are decoration and the announcement is the content. Six grey
  // bars read out as six blank rows is the empty state, said with more
  // confidence than the page has any right to.
  it('keeps the placeholders out of the accessibility tree', async () => {
    const { markup } = await render('pending')

    // One announcement for the surface, not one per bar.
    expect(markup.match(/role="status"/g)).toHaveLength(1)

    const bars = markup.match(/data-slot="skeleton"/g) ?? []
    expect(bars).toHaveLength(4)
    expect(markup.match(/aria-hidden="true"/g)?.length ?? 0).toBeGreaterThanOrEqual(bars.length)
  })

  // A link that arrives carrying a filter must not have the header answer the
  // question the page has not asked yet.
  it('does not claim a count while the fleet is still in flight', async () => {
    const { body } = await render('pending', '?status=offline')

    expect(body).not.toContain('0 of 0 shown')
    expect(body).toContain('every machine registered with the controlplane')
  })
})

describe('a fleet list whose last poll failed', () => {
  const fleet = [host('web-01', 'online'), host('db-01', 'offline')]

  // The bug: the rows were rendered by their own ungated `agents.length > 0`,
  // so this state drew the error panel *and* the fleet below it. An operator
  // reading "could not load agents" above two loaded agents has to guess which
  // half of their screen is lying.
  it('keeps the rows and says they may be stale, rather than both at once', async () => {
    const { body } = await render({ stale: fleet })

    expect(body).toContain('web-01')
    expect(body).toContain('the last refresh failed')
    expect(body).not.toContain('could not load agents')
  })

  // ...and the other direction, so the test above cannot be satisfied by a page
  // that has quietly stopped reporting failure at all: with nothing cached to
  // fall back on, the same failed request is the error panel and nothing else.
  it('still shows the error panel when there is nothing cached to fall back on', async () => {
    const failed = await render('failed')
    const stale = await render({ stale: fleet })

    expect(failed.body).toContain('could not load agents')
    expect(failed.body).not.toContain('the last refresh failed')
    expect(failed.markup).not.toBe(stale.markup)
  })
})

// Several requests make one card, and they fail and arrive independently. A row
// whose converge counts are missing must never read as a converged host: "0
// applied, 0 failed" and "unchanged" are what a healthy machine looks like, and
// this is the page an operator decides from.
describe('a row whose converge summary is not in yet', () => {
  const fleet = [host('web-01', 'online')]

  it('says it is loading rather than that the host has never converged', async () => {
    const { body } = await render(fleet, '', { summary: 'pending' })

    expect(body).toContain('loading convergence')
    // "not converged" is a real fleet state - the controlplane holds no converge
    // for this host - and it is the one reading on this row worth dropping
    // everything for. A request still in flight must not borrow it.
    expect(body).not.toContain('not converged')
  })

  it('says the roll-up could not be read when it failed', async () => {
    const { body } = await render(fleet, '', { summary: 'failed' })

    expect(body).toContain('convergence unavailable')
    expect(body).not.toContain('not converged')
    expect(body).not.toContain('loading convergence')
  })

  // And the honest empty reading is still reachable: a roll-up that answered
  // and simply holds nothing for this host does say so.
  it('does say the host has never converged when the roll-up answered', async () => {
    const { body } = await render(fleet, '', { summary: {} })

    expect(body).toContain('not converged')
    expect(body).not.toContain('convergence unavailable')
    expect(body).not.toContain('loading convergence')
  })

  // Three readings of one cell, and no two of them the same page.
  it('renders three distinct readings', async () => {
    const renders = await Promise.all([
      render(fleet, '', { summary: 'pending' }),
      render(fleet, '', { summary: 'failed' }),
      render(fleet, '', { summary: {} }),
    ])

    expect(new Set(renders.map((r) => r.markup)).size).toBe(3)
  })
})

// The fleet-wide bar had the same failure one level up: it denominated by the
// number of summaries it held rather than by the fleet, so three converged
// hosts out of twenty read "3/3 agents fully converged" under a full green bar.
describe('the fleet convergence roll-up', () => {
  it('counts against the fleet, and names the hosts with nothing on record', async () => {
    const { body } = await render(
      [host('web-01', 'online'), host('web-02', 'online'), host('db-01', 'online')],
      '',
      { summary: { 'web-01': summary({ managed: 4 }) } },
    )

    expect(body).toContain('1/3 agents fully converged')
    expect(body).toContain('2 with no converge on record')
  })

  // One outage, one description. With stale counts still cached the card went on
  // drawing its bar while every row underneath said "convergence unavailable".
  it('says nothing at all when the roll-up could not be read', async () => {
    const { body } = await render([host('web-01', 'online')], '', { summary: 'failed' })

    expect(body).toContain('convergence unavailable')
    expect(body).not.toContain('agents fully converged')
  })
})

// Colour is never the only carrier of meaning, and StatusDot says in its own
// comments that it cannot fix this from where it stands: its trigger is a span
// so that a card-wide anchor keeps one tab stop, which leaves the status word
// pointer-only. A sighted keyboard operator scanning the fleet would get hue and
// nothing else, so the card states the word.
describe('a card carries its status as a word', () => {
  it('shows the status beside the dot, not only as a hue', async () => {
    const { markup } = await render([host('cache-01', 'unreachable')])

    // With every sr-only node stripped out, what is left is what a sighted
    // operator can read. StatusDot's own announcement lives in one of those,
    // so this passes only if the word is also on screen.
    const visible = markup.replace(/<span class="sr-only">[^<]*<\/span>/g, '')

    expect(markup).toContain('unreachable')
    expect(visible).toContain('unreachable')
  })
})

// "behind config" is the one filter that can select nothing for a reason that is
// not the filter: it compares against the commit the source has synced, and
// until that read answers there is nothing to compare against. Sending an
// operator to widen a filter that is working correctly is the page blaming them
// for its own missing input.
describe('the drift filter with no commit to compare against', () => {
  it('says the commit is unknown rather than blaming the filter', async () => {
    const { body } = await render([host('web-01', 'online')], '?status=behind+config')

    expect(body).toContain('no agents match your filters')
    expect(body).toContain('the commit the source has synced is not known')
    expect(body).not.toContain('widen the status filter')
  })

  // The ordinary no-matches hint is still what every other filter gets, so the
  // test above is about this filter and not about the copy having been replaced.
  it('leaves the ordinary hint in place for every other filter', async () => {
    const { body } = await render([host('web-01', 'online')], '?status=offline')

    expect(body).toContain('widen the status filter')
    expect(body).not.toContain('the commit the source has synced is not known')
  })
})
