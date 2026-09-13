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

import type { DesiredState, InstalledPackage } from '@/lib/api/types'
import { View as PackagesTab } from './views/$agentId/packages/View'
import { agentKeys } from './queries'
import { patchKeys } from '@/features/patch/queries'
import { TooltipProvider } from '@/components/ui/tooltip'

// The console's central question is what a host is *told* to hold against what
// it *reported* holding, and the two tabs that hold the halves of that answer
// sat beside each other without ever comparing notes: the state tab rendered
// `nginx` badged `pinned 1.2.3`, this tab rendered `nginx 1.2.1`, and the
// comparison was left to the operator's memory across a tab switch and two
// thousand rows.
//
// These tests pin the comparison itself, not its styling: which rows are called
// declared, which are called drift, and - the case worth most - that an unpinned
// declaration is never reported as drift, since "ensure present" is satisfied by
// whatever version is installed and flagging it would put a warning on every
// managed package on the host.

const AGENT_ID = 'a-1'

const installed = (pkg: string, version: string): InstalledPackage => ({
  ecosystem: 'Debian:12',
  package: pkg,
  version,
})

async function render(inventory: InstalledPackage[], state: Partial<DesiredState>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(patchKeys.inventory(AGENT_ID), inventory)
  client.setQueryData(agentKeys.state(AGENT_ID), state)
  client.setQueryData(patchKeys.vulnerabilities(undefined), {
    enabled: true,
    inventoried_hosts: 1,
    total_hosts: 1,
    vulnerabilities: [],
  })

  const rootRoute = createRootRoute()
  const appRoute = createRoute({ getParentRoute: () => rootRoute, id: 'app' })
  const detailRoute = createRoute({ getParentRoute: () => appRoute, path: '/agents/$agentId' })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      appRoute.addChildren([
        detailRoute.addChildren([
          createRoute({
            getParentRoute: () => detailRoute,
            path: 'packages',
            component: PackagesTab,
          }),
        ]),
      ]),
      createRoute({ getParentRoute: () => rootRoute, path: '/patch' }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/agents/${AGENT_ID}/packages`] }),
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

describe('the installed inventory against the declared state', () => {
  it('flags a pin the host disagrees with', async () => {
    const body = await render([installed('nginx', '1.2.1')], {
      packages: [{ name: 'nginx', ensure: 'present', version: '1.2.3' }],
    } as Partial<DesiredState>)

    expect(body).toContain('pinned 1.2.3')
  })

  it('calls an unpinned declaration declared, never drift', async () => {
    const body = await render([installed('curl', '8.5.0')], {
      packages: [{ name: 'curl', ensure: 'present' }],
    } as Partial<DesiredState>)

    expect(body).toContain('declared')
    expect(body).not.toContain('pinned')
    expect(body).not.toContain('should be absent')
  })

  it('flags a package the state says should not be here at all', async () => {
    const body = await render([installed('telnet', '0.17')], {
      packages: [{ name: 'telnet', ensure: 'absent' }],
    } as Partial<DesiredState>)

    expect(body).toContain('should be absent')
  })

  // Most of two thousand rows on a well-managed host are undeclared, so a badge
  // on every one of them would bury the handful that are not.
  it('says nothing about a package no profile mentions', async () => {
    const body = await render([installed('libfoo', '1.0')], { packages: [] })

    expect(body).toContain('libfoo')
    expect(body).not.toContain('pinned')
    expect(body).not.toContain('should be absent')
  })

  // The declared count belongs in the intro, where it is the reason to read the
  // fourth column at all.
  it('counts the declared rows in the tab description', async () => {
    const body = await render(
      [installed('nginx', '1.2.1'), installed('curl', '8.5.0'), installed('libfoo', '1.0')],
      {
        packages: [
          { name: 'nginx', ensure: 'present', version: '1.2.3' },
          { name: 'curl', ensure: 'present' },
        ],
      } as Partial<DesiredState>,
    )

    expect(body).toContain('2 of them are declared')
  })
})
