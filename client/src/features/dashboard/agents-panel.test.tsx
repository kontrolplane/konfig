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
import { fileKeys } from '@/features/files/queries'
import { patchKeys } from '@/features/patch/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The dashboard's headline numbers and its one named-host panel, which between
// them are the whole answer to "is the fleet all right" for an operator who
// never scrolls. Each of the three cases below is a way the page used to answer
// that question reassuringly while the fleet was not all right:
//
//   - the agents table sorted on last_seen, and a host that has stopped
//     reporting has an old last_seen by definition, so the eight rows were the
//     eight healthiest machines in the fleet by construction;
//   - the health percentage rounded, so two hosts down out of five hundred read
//     as "100% online" directly beneath a banner counting them;
//   - drift counted against an unknown commit, so a controlplane that could not
//     say what was synced rendered "behind: 0".
//
// They are all the same failure - a confident number covering an absence - and
// the file they are testing is written around not making it.

const host = (id: string, status: string, lastSeen: string, extra: Partial<Agent> = {}): Agent =>
  ({ id, name: id, status, last_seen: lastSeen, facts: {}, ...extra }) as Agent

// render mounts the dashboard for a fleet. Only the queries a case actually
// reads are seeded; everything else stays absent, which is the state each panel
// has its own empty branch for and none of them is what these tests are about.
// A thrown render is caught by the router's boundary and becomes an empty
// string, which would make every assertion pass against nothing, so it is
// checked for.
async function render(agents: Agent[], gitSha: string | null = null): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(agentKeys.all, agents)
  client.setQueryData([...agentKeys.all, 'latest-state'], [])
  client.setQueryData(fileKeys.gitSource, gitSha === null ? null : { last_sha: gitSha })
  client.setQueryData(patchKeys.vulnerabilities(undefined), {
    enabled: false,
    inventoried_hosts: 0,
    total_hosts: agents.length,
    vulnerabilities: [],
  })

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

describe('the dashboard agents panel', () => {
  // The panel holds eight rows and the fleet here has ten, so something has to
  // be left out - and which two it leaves out is the entire point. Sorting on
  // recency left out the only two hosts worth showing.
  it('shows the hosts that are not reporting, not the eight most recently seen', async () => {
    const fleet = [
      host('ghost-01', 'unreachable', '2026-09-01T08:00:00Z'),
      host('sleeper-01', 'offline', '2026-09-02T08:00:00Z'),
      ...Array.from({ length: 8 }, (_, i) =>
        host(`web-0${i + 1}`, 'online', `2026-09-13T0${i}:00:00Z`),
      ),
    ]

    const body = text(await render(fleet))

    // Both broken hosts are on the page at all, which sorting by last_seen
    // guaranteed they never would be: their last_seen is the oldest in the
    // fleet precisely because they stopped reporting.
    expect(body).toContain('ghost-01')
    expect(body).toContain('sleeper-01')

    // And in severity order at the top: unreachable is the one agent state that
    // means something is wrong and nobody has said so, offline is a host that
    // said goodbye, and the rest is the fleet working.
    expect(body.indexOf('ghost-01')).toBeLessThan(body.indexOf('sleeper-01'))
    expect(body.indexOf('sleeper-01')).toBeLessThan(body.indexOf('web-0'))

    // Two of the eight online hosts had to give up their row, and they are the
    // two least recently seen of them - recency still orders within a status.
    expect(body).not.toContain('web-01')
    expect(body).not.toContain('web-02')
  })

  it('does not round a fleet with a host down up to 100% online', async () => {
    const fleet = [
      host('down-01', 'offline', '2026-09-01T08:00:00Z'),
      ...Array.from({ length: 199 }, (_, i) => host(`web-${i}`, 'online', '2026-09-13T08:00:00Z')),
    ]

    const body = text(await render(fleet))

    // 199 of 200 is 99.5%, which Math.round reported as 100 - underneath a
    // banner in the same viewport saying one agent was not reporting.
    expect(body).toContain('99% online')
    expect(body).not.toContain('100% online')
  })
})

describe('the dashboard drift tile', () => {
  it('declines to count drift when there is no commit to compare against', async () => {
    const fleet = [
      host('web-01', 'online', '2026-09-13T08:00:00Z', { converged_sha: 'aaaaaaa' }),
      host('web-02', 'online', '2026-09-13T08:00:00Z', { converged_sha: 'bbbbbbb' }),
    ]

    // No git source configured, or a controlplane that could not say: either
    // way there is no target commit, so every host compares as "not behind".
    const body = text(await render(fleet, null))

    expect(body).toContain('no synced commit to compare against')
    // The old sub-line was "2 of 2 reporting a commit" over a value of 0, which
    // reads as a fleet that is entirely up to date with a configuration nobody
    // could name.
    expect(body).not.toContain('reporting a commit')
  })

  it('counts drift once the source has a synced commit', async () => {
    const fleet = [
      host('web-01', 'online', '2026-09-13T08:00:00Z', { converged_sha: 'aaaaaaa' }),
      host('web-02', 'online', '2026-09-13T08:00:00Z', { converged_sha: 'bbbbbbb' }),
    ]

    const body = text(await render(fleet, 'aaaaaaa'))

    expect(body).toContain('2 of 2 reporting a commit')
    expect(body).not.toContain('no synced commit to compare against')
  })
})
