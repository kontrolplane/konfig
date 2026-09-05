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
import { patchKeys } from '@/features/patch/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The dashboard shows patch posture only when the feature is on *and* the fleet
// has one to show. Both conditions are the whole test: a band of zeroes across a
// fleet whose agents predate these facts is a wrong number on the page an
// operator trusts most, and a tile linking to a page this deployment does not
// have is a dead end on the same page.

function host(id: string, facts: Record<string, string>): Agent {
  return { id, name: id, status: 'online', last_seen: '2026-08-26T08:00:00Z', facts } as Agent
}

async function render(agents: Agent[], patchEnabled = true): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(agentKeys.all, agents)
  // The dashboard reads the advisory report for one bit only: whether this
  // deployment has the patch feature at all.
  client.setQueryData(patchKeys.vulnerabilities(undefined), {
    enabled: patchEnabled,
    inventoried_hosts: 0,
    total_hosts: agents.length,
    vulnerabilities: [],
  })
  // Everything else the dashboard reads stays empty; those panels have their own
  // empty states and none of them is what this is about.
  client.setQueryData([...agentKeys.all, 'latest-state'], [])

  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/', component: View }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/agents/$agentId' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/patch' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/orchestration-runs' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/automation' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/events' }),
      createRoute({ getParentRoute: () => rootRoute, path: '/jobs' }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  // A thrown render is caught by the router's boundary and becomes an empty
  // string, which would make every assertion below pass against nothing.
  expect(markup.length).toBeGreaterThan(1000)
  return markup
}

const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('the dashboard patch band', () => {
  it('is hidden when no agent reports a posture', async () => {
    const body = text(await render([host('web-01', { os: 'linux', arch: 'arm64' })]))

    expect(body).not.toContain('security updates')
    expect(body).not.toContain('awaiting reboot')
    // The rest of the dashboard is unaffected.
    expect(body).toContain('agents')
  })

  it('is hidden when the patch feature is off, however much the fleet reports', async () => {
    const body = text(
      await render(
        [
          host('web-01', {
            os: 'linux',
            pending_updates: '9',
            security_updates: '2',
            reboot_required: 'true',
          }),
        ],
        false,
      ),
    )

    // Not the band, and not the banner either: a security count that interrupts
    // the operator has to lead somewhere, and /patch is not a page here.
    expect(body).not.toContain('security updates')
    expect(body).not.toContain('awaiting reboot')
    expect(body).not.toContain('security updates pending')
    expect(body).toContain('agents')
  })

  it('appears once a host reports, even reporting clean', async () => {
    const body = text(
      await render([
        host('web-01', {
          os: 'linux',
          pending_updates: '0',
          security_updates: '0',
          reboot_required: 'false',
        }),
      ]),
    )

    expect(body).toContain('security updates')
    expect(body).toContain('awaiting reboot')
    expect(body).toContain('posture unknown')
  })

  it('interrupts with a banner only for security updates', async () => {
    const clean = text(
      await render([
        host('web-01', { pending_updates: '9', security_updates: '0', reboot_required: 'true' }),
      ]),
    )
    // Pending updates and a waiting reboot are in the band, not in a banner: three
    // banners is three nobody reads.
    expect(clean).not.toContain('security updates pending')

    const exposed = text(
      await render([
        host('web-01', { pending_updates: '9', security_updates: '2' }),
        host('web-02', { pending_updates: '0', security_updates: '0', reboot_required: 'false' }),
      ]),
    )
    expect(exposed).toContain('1 of 2 agents have security updates pending')
    expect(exposed).toContain('2 waiting in total')
  })

  it('counts hosts that never reported as unknown rather than as clean', async () => {
    const markup = await render([
      host('web-01', { pending_updates: '0', security_updates: '0', reboot_required: 'false' }),
      host('legacy-01', { role: 'legacy' }),
    ])
    const body = text(markup)

    expect(body).toContain('posture unknown')
    // The tile links to the page that explains coverage rather than dead-ending.
    expect(markup).toContain('href="/patch"')
  })
})
