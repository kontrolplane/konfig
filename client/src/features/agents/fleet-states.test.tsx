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

// The list reads its search params through `agentsRoute.useSearch()`, which
// resolves by route id - so the tree has to mirror the real one's shape: the
// pathless `app` layout route with `/agents` beneath it.
async function render(
  fleet: Agent[] | 'failed',
  search = '',
): Promise<{ markup: string; body: string }> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  client.setQueryData([...agentKeys.all, 'converge-summary'], {})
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
  } else {
    client.setQueryData(agentKeys.all, fleet)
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
  // string, which satisfies every negative assertion below against no page.
  expect(markup.length).toBeGreaterThan(1000)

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
    expect(body).toContain('the request to the control plane failed')
    expect(body).not.toContain('no agents yet')
    expect(body).not.toContain('no agents match your filters')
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

    expect(body).toContain('every machine registered with the control plane')
    expect(body).not.toContain('shown;')
  })
})
