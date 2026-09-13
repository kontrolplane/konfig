import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'

import { AppSidebar } from './app-sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SidebarProvider } from '@/components/ui/sidebar'

// The sidebar answers one question on every route - "where am I?" - and it
// answered it twice: once visually, from a prefix match it computed itself, and
// once to assistive tech, from TanStack's own prefix matching, which considers
// to="/" active on every path in the console. So a screen reader on /agents was
// told "agents, current page" and "dashboard, current page", while an operator
// who opened a reactor saw nothing selected at all, because /reactors/$id is
// not under /automation. Both answers come off the page trail now, and these
// tests pin that there is exactly one of them and that it is the right one.
//
// Rendered to a string in the same no-DOM harness the rest of the console's
// render tests use. The footer's account menu is the one part of the sidebar
// that needs a session, and it reads it from a cookie there is no document to
// hold: signed out, it renders nothing, which is what the stub says.
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ account: null }) }))

// Every destination the sidebar links to, plus the detail routes whose trail is
// what is under test. A Link to a path the router has never heard of is a type
// error, so this list doubles as the check that no entry points at nothing.
const PATHS = [
  '/',
  '/agents',
  '/agents/$agentId',
  '/patch',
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
]

async function render(path: string): Promise<string> {
  const rootRoute = createRootRoute({ component: () => <AppSidebar /> })
  const router = createRouter({
    routeTree: rootRoute.addChildren(
      PATHS.map((p) => createRoute({ getParentRoute: () => rootRoute, path: p })),
    ),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <TooltipProvider>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  )

  expect(markup.length).toBeGreaterThan(1000)
  return markup
}

// The href of every nav link the given attribute is set on, in document order.
// Nav links only: the logo above them is also a link to "/", and TanStack forces
// aria-current="page" onto any Link it considers active, overriding anything
// passed in - so on the dashboard the logo announces itself too, and there is no
// prop that stops it. The rail class is what tells the two apart.
function hrefsWith(markup: string, attribute: string): string[] {
  const links = markup.match(/<a\b[^>]*>/g) ?? []
  return links
    .filter((tag) => tag.includes('data-active:before:absolute') && tag.includes(attribute))
    .map((tag) => tag.match(/href="([^"]*)"/)?.[1] ?? '')
}

const current = (markup: string) => hrefsWith(markup, 'aria-current="page"')
const highlighted = (markup: string) => hrefsWith(markup, 'data-active="true"')

describe('sidebar active state', () => {
  it.each([
    ['/', '/'],
    ['/agents', '/agents'],
    ['/agents/web-01', '/agents'],
    ['/jobs/job-1', '/jobs'],
    ['/access/audit', '/access/audit'],
    ['/automation/schedules', '/automation'],
    // The three that lit nothing: top-level detail routes reached from the
    // automation hub, none of which start with /automation.
    ['/reactors/reactor-1', '/automation'],
    ['/orchestrations/orch-1', '/automation'],
    ['/schedules/nightly', '/automation'],
  ])('marks one entry as the current page on %s', async (path, expected) => {
    const markup = await render(path)
    expect(current(markup)).toEqual([expected])
    expect(highlighted(markup)).toEqual([expected])
  })

  it('does not claim the dashboard is the current page everywhere else', async () => {
    const markup = await render('/events')
    expect(current(markup)).not.toContain('/')
    // An explicit token rather than a missing attribute, so it overrides the
    // one Link would otherwise set for itself.
    expect(markup).toContain('aria-current="false"')
  })

  it('leaves every entry unlit on a page the trail does not know', async () => {
    const markup = await render('/account')
    expect(current(markup)).toEqual([])
  })
})

describe('sidebar landmarks', () => {
  it('is a navigation landmark with a name', async () => {
    const markup = await render('/')
    expect(markup).toContain('role="navigation"')
    expect(markup).toContain('aria-label="console"')
  })

  it('names each menu after the group heading above it', async () => {
    const markup = await render('/')
    for (const group of ['fleet', 'configuration', 'access']) {
      expect(markup).toContain(`id="nav-${group}"`)
      expect(markup).toContain(`aria-labelledby="nav-${group}"`)
    }
  })
})
