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
import { View as AgentOverview } from './views/$agentId/View'
import { View as AgentList } from './views/View'
import { agentKeys } from './queries'
import { patchKeys } from '@/features/patch/queries'
import { profileKeys } from '@/features/profiles/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The agent pages read patch posture out of facts the host already reports, and
// those facts arrive whether or not the deployment turned the feature on. So
// "the host said something" is not enough to show it: a patch cell on the agent
// overview, or a security flag in the fleet list, on a console with no patch
// page is an offer it cannot keep - the operator clicks through to nothing.

const AGENT_ID = 'a-1'

function host(facts: Record<string, string>): Agent {
  return {
    id: AGENT_ID,
    name: 'web-01',
    status: 'online',
    last_seen: '2026-08-26T08:00:00Z',
    facts,
  } as Agent
}

// Both pages live under the pathless `app` layout route in the real tree, and
// the overview reads its param from that id, so the test tree mirrors the shape
// rather than the auth gate that route also carries.
//
// The one bit either page wants from the advisory report: does this deployment
// have the patch feature at all.
//
// A thrown render is swallowed by the router's boundary and becomes an empty
// string, which would make every "not.toContain" below pass against nothing.
async function renderMarkup(
  path: '/agents' | `/agents/${string}`,
  agent: Agent,
  patchEnabled: boolean,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(agentKeys.all, [agent])
  client.setQueryData(agentKeys.detail(agent.id), agent)
  client.setQueryData([...agentKeys.all, 'converge-summary'], {})
  client.setQueryData([...agentKeys.all, 'latest-state'], [])
  client.setQueryData(profileKeys.agentProfiles(agent.id), [])
  client.setQueryData(patchKeys.vulnerabilities(undefined), {
    enabled: patchEnabled,
    inventoried_hosts: 0,
    total_hosts: 1,
    vulnerabilities: [],
  })

  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({
    getParentRoute: () => appRoute,
    path: '/agents/$agentId',
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        createRoute({ getParentRoute: () => appRoute, path: '/agents', component: AgentList }),
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: '/', component: AgentOverview }),
          createRoute({ getParentRoute: () => detailRoute, path: 'packages' }),
        ]),
      ]),
      createRoute({ getParentRoute: () => rootRoute, path: '/patch' }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  expect(markup.length).toBeGreaterThan(500)
  return markup
}

// The same render, read as a person would: tags stripped, so an assertion is
// about what the page says rather than about a class name that says nothing.
async function render(path: '/agents' | `/agents/${string}`, agent: Agent, patchEnabled: boolean) {
  const markup = await renderMarkup(path, agent, patchEnabled)
  return markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}

const NEEDS_PATCHING = {
  os: 'linux',
  arch: 'amd64',
  pending_updates: '7',
  security_updates: '3',
}

describe('the agent overview patch cell', () => {
  it('is shown when the feature is on and the host reported', async () => {
    const body = await render(`/agents/${AGENT_ID}`, host(NEEDS_PATCHING), true)

    expect(body).toContain('security updates')
    expect(body).toContain('3 security')
  })

  // The rest of the overview is unaffected (the name is the layout's, not this
  // view's, so the identity card stands in for it here).
  it('is hidden when the feature is off, however loudly the facts read', async () => {
    const body = await render(`/agents/${AGENT_ID}`, host(NEEDS_PATCHING), false)

    expect(body).not.toContain('security updates')
    expect(body).not.toContain('3 security')
    expect(body).toContain('agent id')
    expect(body).toContain('linux/amd64')
  })
})

describe('the fleet list patch flag', () => {
  it('is shown when the feature is on and the host needs patching', async () => {
    const body = await render('/agents', host(NEEDS_PATCHING), true)

    expect(body).toContain('security updates')
  })

  it('is hidden when the feature is off', async () => {
    const body = await render('/agents', host(NEEDS_PATCHING), false)

    expect(body).not.toContain('security updates')
    expect(body).toContain('web-01')
  })
})

// The badge these surfaces render is the patch feature's, and its colours come
// from the console's outcome variants rather than from a palette class picked at
// the call site. That is not a style preference: index.css records that the
// hand-written warning colour here measured 2.93:1, below even the 3:1 floor for
// non-text, which made the pills reporting whether the fleet was healthy the
// least readable thing on the page - and a raw class needs a hand-written `dark:`
// half, which is how three surfaces showing one state drift into three colours.
//
// Asserted from here rather than only in the patch feature's own tests because
// these are the pages an operator actually reads it on, and a regression would
// arrive as somebody styling one call site.
describe('how patch posture is coloured on the agent pages', () => {
  it.each([
    ['the agent overview', `/agents/${AGENT_ID}` as const],
    ['the fleet list', '/agents' as const],
  ])('uses the console’s outcome variants on %s', async (_label, path) => {
    // render() strips the tags, and a class name only exists inside one, so this
    // reaches for the markup the same way the console's other class assertions
    // do: through a render whose tags are intact.
    const markup = await renderMarkup(path, host(NEEDS_PATCHING), true)

    expect(markup).toContain('data-slot="badge"')
    expect(markup).not.toMatch(/(text|bg|border)-(amber|green|red|emerald|yellow|orange)-\d00\b/)
  })
})
