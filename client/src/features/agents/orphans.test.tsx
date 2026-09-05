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

import type { DesiredState } from '@/lib/api/types'
import { View as StateTab } from './views/$agentId/state/View'
import { agentKeys } from './queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The state tab has to answer two questions, and the second one is new: what is
// this host supposed to hold, and what does it still hold that nothing declares
// any more. The second must survive the first being empty - a host whose whole
// desired state was removed renders "no desired state yet", and that is exactly
// the host whose leftovers matter.

const AGENT_ID = 'a-1'

async function render(state: Partial<DesiredState>): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(agentKeys.state(AGENT_ID), state)

  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({ getParentRoute: () => appRoute, path: '/agents/$agentId' })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        detailRoute.addChildren([
          createRoute({ getParentRoute: () => detailRoute, path: 'state', component: StateTab }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}/state`] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  )
  expect(markup.length).toBeGreaterThan(200)
  return markup.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}

describe('resources that are no longer declared', () => {
  it('are listed beside the state that is', async () => {
    const body = await render({
      files: [{ name: 'motd', path: '/etc/motd', content: '' }],
      orphans: [{ id: 'file.issue', kind: 'file', orphaned_at: '2026-08-20T08:00:00Z' }],
    } as Partial<DesiredState>)

    expect(body).toContain('no longer declared')
    expect(body).toContain('file.issue')
  })

  // The regression this test exists for: the emptiness check used to return
  // before anything else could render, so the host with nothing declared and
  // everything left over showed the friendly onboarding notice and no orphans.
  it('are listed even when nothing is declared at all', async () => {
    const body = await render({
      orphans: [{ id: 'package.nginx', kind: 'package', orphaned_at: '2026-08-20T08:00:00Z' }],
    } as Partial<DesiredState>)

    expect(body).toContain('no longer declared')
    expect(body).toContain('package.nginx')
  })

  it('say nothing at all when there are none', async () => {
    const body = await render({
      files: [{ name: 'motd', path: '/etc/motd', content: '' }],
      orphans: [],
    } as Partial<DesiredState>)

    expect(body).not.toContain('no longer declared')
  })
})

describe('the commit a host converged', () => {
  it('is shown, and flags a host behind the source', async () => {
    const body = await render({
      files: [{ name: 'motd', path: '/etc/motd', content: '' }],
      converged_sha: 'abc1234def5678',
      source_sha: 'ffff999aaaa111',
    } as Partial<DesiredState>)

    expect(body).toContain('converged at')
    expect(body).toContain('abc1234')
    expect(body).toContain('behind ffff999')
  })

  it('is not flagged when the host is at the source', async () => {
    const body = await render({
      files: [{ name: 'motd', path: '/etc/motd', content: '' }],
      converged_sha: 'abc1234def5678',
      source_sha: 'abc1234def5678',
    } as Partial<DesiredState>)

    expect(body).toContain('abc1234')
    expect(body).not.toContain('behind')
  })

  // A host that has never reported a commit must read as neither synced nor
  // behind: the same rule the patch page follows for a host with no posture.
  it('says nothing was reported rather than guessing', async () => {
    const body = await render({
      files: [{ name: 'motd', path: '/etc/motd', content: '' }],
      source_sha: 'ffff999aaaa111',
    } as Partial<DesiredState>)

    expect(body).toContain('no commit reported')
    expect(body).not.toContain('behind')
  })
})
