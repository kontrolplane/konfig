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
import { agentKeys, agentStateQuery } from './queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The state tab has to answer two questions, and the second one is new: what is
// this host supposed to hold, and what does it still hold that nothing declares
// any more. The second must survive the first being empty - a host whose whole
// desired state was removed renders "no desired state yet", and that is exactly
// the host whose leftovers matter.

const AGENT_ID = 'a-1'

// React Query optimistically resets a failed query to pending as soon as an
// observer mounts, because it means to retry it - so without `retryOnMount` off
// the failed read below renders as a skeleton and the assertion that the error
// reading is not the empty one passes against two grey bars.
const RETRYLESS = { retry: false, retryOnMount: false } as const

async function render(state: Partial<DesiredState> | 'failed'): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })
  if (state === 'failed') {
    await client.prefetchQuery({
      ...agentStateQuery(AGENT_ID),
      queryFn: () => Promise.reject(new Error('the control plane is unreachable')),
    })
  } else {
    client.setQueryData(agentKeys.state(AGENT_ID), state)
  }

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

// The regression this test exists for: the emptiness check used to return
// before anything else could render, so the host with nothing declared and
// everything left over showed the friendly onboarding notice and no orphans.
describe('resources that are no longer declared', () => {
  it('are listed beside the state that is', async () => {
    const body = await render({
      files: [{ name: 'motd', path: '/etc/motd', content: '' }],
      orphans: [{ id: 'file.issue', kind: 'file', orphaned_at: '2026-08-20T08:00:00Z' }],
    } as Partial<DesiredState>)

    expect(body).toContain('no longer declared')
    expect(body).toContain('file.issue')
  })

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

// A host that has never reported a commit must read as neither synced nor
// behind: the same rule the patch page follows for a host with no posture.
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

  it('says nothing was reported rather than guessing', async () => {
    const body = await render({
      files: [{ name: 'motd', path: '/etc/motd', content: '' }],
      source_sha: 'ffff999aaaa111',
    } as Partial<DesiredState>)

    expect(body).toContain('no commit reported')
    expect(body).not.toContain('behind')
  })
})

// The tab's own version of the error/empty confusion, and the reason it belongs
// beside the orphans tests: both are cases where the friendly first-run notice
// is the wrong answer. A host whose state could not be read is not a host with
// nothing declared - the first sends an operator to their config repo to add a
// profile that may already be there, while the thing that is actually broken
// says nothing at all.
describe('a desired state that could not be read', () => {
  // Matched on the two things that cannot change without the reading changing -
  // that it names the controlplane, and that it does *not* send the operator to
  // the config repo - rather than on the sentences. The wording of this tab is
  // its own file's to choose, and the console currently spells the noun both
  // "controlplane" and "control plane"; pinning a sentence here would make an
  // honest rewording over there look like a regression.
  const CONTROLPLANE = /control ?plane/
  const CONFIG_REPO = 'config repo'

  it('names the controlplane rather than offering the first-run notice', async () => {
    const body = await render('failed')

    expect(body).toMatch(/could not load/)
    expect(body).toMatch(CONTROLPLANE)
    expect(body).not.toContain(CONFIG_REPO)
  })

  // The other half, so the assertion above cannot be satisfied by a page that
  // simply stopped rendering the notice: a host that genuinely holds nothing
  // does still get it, and it is the config repo that gets it a profile.
  it('does offer the first-run notice for a host that genuinely holds nothing', async () => {
    const body = await render({} as Partial<DesiredState>)

    expect(body).toContain(CONFIG_REPO)
    expect(body).not.toMatch(/could not load/)
  })

  // A render that throws becomes the empty string inside the router's boundary,
  // and the empty string satisfies both negative assertions above. The two
  // readings have to be two different pages.
  it('never reaches the same page from the two states', async () => {
    const failed = await render('failed')
    const empty = await render({} as Partial<DesiredState>)

    expect(failed).not.toBe(empty)
  })

  // And an orphan cannot be reported off a read that failed: there is nothing
  // to report, and "nothing is left over" is a claim about the host.
  it('claims nothing about leftovers it could not ask about', async () => {
    const body = await render('failed')

    expect(body).not.toContain('no longer declared')
  })
})
