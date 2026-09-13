import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import { SiteHeader } from './site-header'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SidebarProvider } from '@/components/ui/sidebar'

// The breadcrumb is the only way back out of a detail page that does not go
// through the sidebar, and for three whole sections it was not a way back at
// all: the header kept its own copy of the route table, and 'jobs', 'patch' and
// 'audit' were missing from it - so /jobs/$jobId rendered "jobs" as an
// unclickable "you are here", naming the list the operator was not on and
// offering no link to it. Both halves now come from lib/navigation together.

const PATHS = [
  '/',
  '/agents',
  '/agents/$agentId',
  '/patch',
  '/patch/$vulnerabilityId',
  '/jobs',
  '/jobs/$jobId',
  '/orchestration-runs',
  '/events',
  '/source',
  '/profiles',
  '/values',
  '/modules',
  '/files',
  '/automation',
  '/automation/orchestrations',
  '/automation/schedules',
  '/reactors/$reactorId',
  '/orchestrations/$orchestrationId',
  '/schedules/$scheduleId',
  '/access/organisation',
  '/access/users',
  '/access/audit',
  '/settings',
  '/documentation',
  '/account',
  '/legal',
]

async function render(path: string): Promise<string> {
  const rootRoute = createRootRoute({ component: () => <SiteHeader /> })
  const router = createRouter({
    routeTree: rootRoute.addChildren(
      PATHS.map((p) => createRoute({ getParentRoute: () => rootRoute, path: p })),
    ),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()

  return renderToStaticMarkup(
    <TooltipProvider>
      <SidebarProvider>
        <RouterProvider router={router} />
      </SidebarProvider>
    </TooltipProvider>,
  )
}

// The breadcrumb as a reader meets it: each crumb's label, and where it leads if
// anywhere.
function crumbs(markup: string): [label: string, to: string | null][] {
  const list = markup.slice(markup.indexOf('breadcrumb-list'), markup.lastIndexOf('</nav>'))
  const items = list.split('<li').slice(1)
  return items
    .map((item) => {
      const label = item
        .slice(item.indexOf('>') + 1)
        .replace(/<[^>]+>/g, '')
        .replace(/&#x27;/g, "'")
        .trim()
      const href = item.match(/href="([^"]*)"/)
      return [label, href ? href[1] : null] as [string, string | null]
    })
    .filter(([label]) => label.length > 0)
}

describe('breadcrumb', () => {
  it.each([
    ['/jobs/job-1', ['fleet', 'jobs'], '/jobs'],
    ['/patch/CVE-2024-0001', ['fleet', 'patch'], '/patch'],
    ['/agents/web-01', ['fleet', 'agents'], '/agents'],
    ['/values/db.password', ['configuration', 'values'], '/values'],
  ])('leads back to the list from %s', async (path, labels, back) => {
    const markup = await render(path)
    expect(crumbs(markup).map(([label]) => label)).toEqual(labels)
    expect(crumbs(markup)[1][1]).toBe(back)
  })

  it('does not link the page it is already on', async () => {
    const markup = await render('/access/audit')
    expect(crumbs(markup)).toEqual([
      ['access', null],
      ['audit', null],
    ])
    // BreadcrumbPage, which is where aria-current="page" belongs: the crumb
    // naming the open page, not one naming a list it is not on.
    expect(markup).toContain('aria-current="page"')
  })

  // A grouping label heads a sidebar group rather than a page, so it stays
  // plain text instead of a link that goes nowhere.
  it('leaves a grouping label unlinked', async () => {
    const markup = await render('/reactors/reactor-1')
    expect(crumbs(markup)).toEqual([
      ['configuration', null],
      ['automation', '/automation'],
      ['reactors', '/automation'],
    ])
  })

  it('says nothing on a route it does not know', async () => {
    expect(crumbs(await render('/account'))).toEqual([['account', null]])
  })
})
