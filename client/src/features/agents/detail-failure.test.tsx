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
import { Layout } from './views/$agentId/Layout'
import { agentKeys, agentDetailQuery } from './queries'
import { patchKeys } from '@/features/patch/queries'
import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'

// A failed request and a deregistered host both leave `agent` undefined, and
// this page only ever asked the second question. So an unreachable controlplane
// told an operator their machine "may have been deregistered from the fleet" -
// a sentence that sends somebody to re-enrol a host that never left, on the
// evidence of a request that never arrived.
//
// The two readings are the whole file. They are not interchangeable and they
// are not both safe: "not found" is a claim about the fleet, and only a
// controlplane that actually answered is entitled to make it.

// Without this a seeded failure renders as the loading skeleton, because React
// Query optimistically resets a failed query to pending when an observer mounts.
const RETRYLESS = { retry: false, retryOnMount: false } as const

const AGENT_ID = 'a-1'

const agent: Agent = {
  id: AGENT_ID,
  name: 'web-01',
  status: 'online',
  organisation_id: '00000000-0000-0000-0000-000000000000',
  last_seen: '2026-08-26T08:00:00Z',
  facts: { role: 'web' },
} as Agent

// `state` is the answers the detail read can give. `failed` is a real
// rejection rather than a hand-built error state; `gone` is the controlplane
// answering that there is no such agent, which reaches the page as a resolved
// query holding nothing.
//
// `paused` is the first load that is not in flight: React Query holds a query in
// status 'pending' with fetchStatus 'idle' whenever it will not run it yet -
// the browser is offline, or a retry is waiting out its backoff. It exists as a
// case here because it is the one state where v5's `isLoading` and `isPending`
// disagree (`isLoading` is `isPending && isFetching`), and a page branching on
// the former fell past its skeleton into "not found".
type Detail = 'loaded' | 'failed' | 'gone' | 'loading' | 'paused'

// The loaded header carries a converge button, which reads the signed-in account
// - and AuthProvider takes it from a cookie at construction. There is no DOM
// here, so the smallest document that satisfies that read stands in: no cookie,
// so no account, so the button renders in its least privileged form. Anything
// richer would be this test asserting about a role it invented.
function withDocument<T>(run: () => T): T {
  const had = 'document' in globalThis
  if (!had) {
    Object.defineProperty(globalThis, 'document', { value: { cookie: '' }, configurable: true })
  }
  try {
    return run()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

async function render(state: Detail): Promise<string> {
  const client = new QueryClient({
    // `enabled: false` is how a first load that is not in flight is reproduced
    // without a network stack: status stays 'pending' and fetchStatus stays
    // 'idle', which is exactly the shape React Query gives an offline browser or
    // a retry inside its backoff. The seeded queries below are unaffected -
    // setQueryData resolves them to success whether or not they may fetch.
    defaultOptions: { queries: { ...RETRYLESS, ...(state === 'paused' && { enabled: false }) } },
  })
  // Through the key factory rather than a re-typed `[...agentKeys.all,
  // 'converge-summary']`: a hand-spelled key here seeds a cache entry the page
  // does not read, so the band renders its own unfed state and the assertions
  // below start passing for the wrong reason.
  client.setQueryData(agentKeys.summary(), {})
  client.setQueryData(patchKeys.vulnerabilities(undefined), {
    enabled: false,
    inventoried_hosts: 0,
    total_hosts: 0,
    vulnerabilities: [],
  })

  if (state === 'failed') {
    await client.prefetchQuery({
      ...agentDetailQuery(AGENT_ID),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (state === 'gone') {
    client.setQueryData(agentKeys.detail(AGENT_ID), null)
  } else if (state === 'loaded') {
    client.setQueryData(agentKeys.detail(AGENT_ID), agent)
  }

  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({
    getParentRoute: () => appRoute,
    path: '/agents/$agentId',
    component: Layout,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        createRoute({ getParentRoute: () => appRoute, path: '/agents' }),
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: '/' }),
          createRoute({ getParentRoute: () => detailRoute, path: 'tasks' }),
          createRoute({ getParentRoute: () => detailRoute, path: 'state' }),
          createRoute({ getParentRoute: () => detailRoute, path: 'packages' }),
          createRoute({ getParentRoute: () => detailRoute, path: 'settings' }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}`] }),
  })
  await router.load()

  const markup = withDocument(() =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AuthProvider>
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>
        </AuthProvider>
      </QueryClientProvider>,
    ),
  )

  // A thrown render becomes an empty string inside the router's boundary, and an
  // empty string contains neither of the two sentences this file is about.
  expect(markup.length).toBeGreaterThan(200)

  return markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
}

describe('an agent page that cannot show an agent', () => {
  it('says it could not load when the request failed', async () => {
    const body = await render('failed')

    expect(body).toContain('could not load this agent')
    expect(body).toContain('the request to the controlplane failed')
  })

  // The assertion the whole file turns on. A request that never arrived is not
  // evidence a host left the fleet, so the deregistration hint must be absent -
  // it is an instruction to go and re-enrol a machine.
  it('never suggests the host was deregistered on a failed request', async () => {
    const body = await render('failed')

    expect(body).not.toContain('deregistered')
    expect(body).not.toContain('agent not found')
  })

  // The other half: when the controlplane does answer, and answers that there is
  // no such agent, the deregistration hint is the right one and has to survive.
  it('says the agent was not found when the controlplane answered that', async () => {
    const body = await render('gone')

    expect(body).toContain('agent not found')
    expect(body).toContain('deregistered from the fleet')
    expect(body).not.toContain('could not load this agent')
  })

  // DetailNotFound's default hint is the git-source reason, and it is right for
  // every other entity in the console: a profile, a value, a module is gone
  // because the repo no longer declares it. An agent is not one of those. It
  // goes missing because a machine deregistered itself, and a host that
  // deregistered leaves no trace in anybody's konfig.hcl - so the default sends
  // an operator to read a repo that will tell them nothing, while the machine
  // that actually left says nothing either. This page has to pass its own hint,
  // and the default must not be able to leak back in by somebody dropping the
  // prop.
  it('blames deregistration and never the git source', async () => {
    const body = await render('gone')

    expect(body).toContain('deregistered')
    expect(body).not.toContain('git source')
    expect(body).not.toContain('removed from the git')
  })

  // Neither state may be reached while the answer is still in flight. Flashing
  // "not found" for one paint and then the host teaches an operator to distrust
  // both, which is the same failure the patch feature gate guards against.
  it('says neither while the request is still in flight', async () => {
    const body = await render('loading')

    expect(body).not.toContain('agent not found')
    expect(body).not.toContain('could not load this agent')
  })

  // The tab bar depends on the route param alone, so it is drawn before the
  // agent arrives rather than popping into existence with it. It must not
  // survive into the two dead ends above, though: tabs over a page that has no
  // agent are four links to four more copies of the same failure.
  it('draws the tab bar while loading, and drops it once there is no agent', async () => {
    expect(await render('loading')).toContain('overview')
    expect(await render('failed')).not.toContain('overview')
    expect(await render('gone')).not.toContain('overview')
  })

  // Both dead ends leave a way out. A page that says only "not found" strands an
  // operator who arrived from a bookmark with no route back into the console:
  // each of these cards replaces the whole page, the chrome's own back link
  // included, so the link has to be in the card. DetailNotFound has always had
  // one; the failed card only got `backTo`/`backLabel` once this asserted it,
  // and asserting the failure sentence instead was how it stayed missing.
  it('offers a way back to the fleet from either dead end', async () => {
    expect(await render('gone')).toContain('back to agents')
    expect(await render('failed')).toContain('back to agents')
  })

  // The loading page is a third reading, not a softer version of either dead
  // end, and it is the only one an operator is expected to leave by choice -
  // which is why the chrome stays: the back link out of the page and the tab bar
  // across it. A detail page that swaps its whole self for a skeleton takes both
  // with it, and somebody watching a slow controlplane then has nowhere to go.
  it('keeps the way out and the tab bar while the request is in flight', async () => {
    const body = await render('loading')

    expect(body).toContain('agents')
    expect(body).toContain('overview')
    expect(body).toContain('settings')
  })

  // The regression the isLoading → isPending migration fixes, and the reason
  // that migration is not cosmetic. `isLoading` is false for a first load that
  // React Query has not started - an offline browser, a retry inside its
  // backoff - so a page branching on it walked straight past its skeleton into
  // the `!agent` branch and told the operator their host had been deregistered.
  // The console had not asked anybody anything at that point.
  it('reads a first load that has not started as loading, not as a missing host', async () => {
    const body = await render('paused')

    expect(body).not.toContain('agent not found')
    expect(body).not.toContain('deregistered')
    expect(body).not.toContain('could not load this agent')
    // Positively the loading branch, so this cannot be satisfied by a render
    // that produced nothing at all.
    expect(body).toContain('loading agent')
  })

  // The four readings pairwise, because "the wrong sentence is absent" is the
  // weaker half of the promise. A component that throws renders as the empty
  // string inside the router's boundary and satisfies every not.toContain above;
  // what has to hold is that these are four different pages.
  it('renders four distinguishable readings', async () => {
    const bodies = {
      loading: await render('loading'),
      failed: await render('failed'),
      gone: await render('gone'),
      loaded: await render('loaded'),
    }

    const seen = Object.entries(bodies)
    for (const [name, body] of seen) {
      for (const [other, otherBody] of seen) {
        if (name !== other) expect(body).not.toBe(otherBody)
      }
    }
  })
})

// The success case, so the assertions above are about which branch rendered
// rather than about strings that never appear on this page.
describe('an agent page that has its agent', () => {
  it('shows the host and neither failure', async () => {
    const body = await render('loaded')

    expect(body).toContain('web-01')
    expect(body).toContain('role=web')
    expect(body).not.toContain('agent not found')
    expect(body).not.toContain('could not load this agent')
  })
})
