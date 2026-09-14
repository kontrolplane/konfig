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

// render mounts the dashboard for a fleet. The advisory report is read for one
// bit only, whether this deployment has the patch feature at all, and everything
// else the dashboard reads stays empty - those panels have their own empty
// states and none of them is what these tests are about. A thrown render is
// caught by the router's boundary and becomes an empty string, which would make
// every assertion pass against nothing, so it is checked for.
//
// `patchEnabled: 'unresolved'` leaves the advisory report unseeded, which is the
// third answer that read can give: not "off" but "not yet". `fleet: 'failed'`
// fails the agents read for real, because a banner counting hosts is only
// allowed to be silent for one reason, and "the fleet could not be read" is not
// it being clean.
async function render(
  agents: Agent[],
  patchEnabled: boolean | 'unresolved' = true,
  fleet: 'answered' | 'failed' = 'answered',
): Promise<string> {
  // retryOnMount off as well as retry: React Query resets a failed query to
  // pending as soon as an observer mounts, because it means to retry it, so the
  // failed fleet below would otherwise render as a skeleton.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  })
  if (fleet === 'failed') {
    await client.prefetchQuery({
      queryKey: agentKeys.all,
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else {
    client.setQueryData(agentKeys.all, agents)
  }
  if (patchEnabled !== 'unresolved') {
    client.setQueryData(patchKeys.vulnerabilities(undefined), {
      enabled: patchEnabled,
      inventoried_hosts: 0,
      total_hosts: agents.length,
      vulnerabilities: [],
    })
  }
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
  expect(markup.length).toBeGreaterThan(1000)
  return markup
}

const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

// The patch band's job is to say what the fleet is waiting on without taking
// over the dashboard: the rest of it stays unaffected. Pending updates and a
// waiting reboot live in the band rather than a banner, because three banners is
// three nobody reads, and a security count that interrupts the operator has to
// lead somewhere - which /patch is not, here. The tile links to the page that
// explains coverage rather than dead-ending.
describe('the dashboard patch band', () => {
  it('is hidden when no agent reports a posture', async () => {
    const body = text(await render([host('web-01', { os: 'linux', arch: 'arm64' })]))

    expect(body).not.toContain('security updates')
    expect(body).not.toContain('awaiting reboot')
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

    expect(body).not.toContain('security updates')
    expect(body).not.toContain('awaiting reboot')
    expect(body).not.toContain('security updates pending')
    expect(body).toContain('agents')
  })

  it('says nothing about patch for a fleet reporting clean', async () => {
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

    // The band of patch tiles is gone from this page: exposure interrupts with a
    // banner when there is any, and the detail lives on /patch. A clean fleet
    // should therefore leave no patch trace on the dashboard at all, rather than
    // spending a headline slot on a zero.
    expect(body).not.toContain('security updates pending')
    expect(body).not.toContain('awaiting reboot')
    expect(body).toContain('agents')
  })

  it('interrupts with a banner only for security updates', async () => {
    const clean = text(
      await render([
        host('web-01', { pending_updates: '9', security_updates: '0', reboot_required: 'true' }),
      ]),
    )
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

  // The headline band carries one patch number now, so "unknown" is no longer a
  // tile of its own. The guarantee it protected still holds and still matters: a
  // fleet where some hosts have never reported must not be summarised as though
  // their silence were a clean bill of health. What says so is that the tile
  // counts only hosts with security updates and links to the page that explains
  // coverage properly, rather than presenting a fleet-wide zero.
  it('does not read a host that never reported as clean', async () => {
    const body = text(
      await render([
        host('web-01', { pending_updates: '0', security_updates: '0', reboot_required: 'false' }),
        host('legacy-01', { role: 'legacy' }),
      ]),
    )

    // One of these two has said nothing about its posture, so the page must not
    // summarise the fleet as clean - the failure mode is a reassuring number
    // covering a host that was never asked.
    expect(body).not.toContain('up to date')
    expect(body).not.toContain('security updates pending')
  })

  // Two more ways the banner has to stay quiet, both of them §1 rather than
  // patch: it counts hosts, so it may only speak from a fleet read and a feature
  // answer it actually has. Suppressing it while the feature read is in flight
  // is the same call `features/patch/enabled.ts` documents - before the report
  // arrives the answer is "not yet", not "off" - and the cost of getting this
  // wrong is a tile linking to a page this deployment does not have.
  it('says nothing about exposure until the controlplane has answered', async () => {
    const exposed = [host('web-01', { pending_updates: '9', security_updates: '2' })]

    const unresolved = text(await render(exposed, 'unresolved'))
    expect(unresolved).not.toContain('security updates pending')

    // The same fleet, once the feature read lands: the banner is genuinely
    // reachable, which is what stops the assertion above passing against a page
    // that never renders it at all.
    const resolved = text(await render(exposed))
    expect(resolved).toContain('1 of 1 agent has security updates pending')
  })

  it('does not read an unreachable fleet as an unexposed one', async () => {
    const body = text(
      await render(
        [host('web-01', { pending_updates: '9', security_updates: '2' })],
        true,
        'failed',
      ),
    )

    // No banner - the count would be over zero hosts - and, crucially, the page
    // says why instead of leaving the silence to be read as good news.
    expect(body).not.toContain('security updates pending')
    expect(body).toContain('could not load the fleet')
  })
})
