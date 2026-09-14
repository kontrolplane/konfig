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

import { AuthProvider } from '@/lib/auth'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Layout } from '@/components/Layout'
import { patchKeys } from '@/features/patch/queries'
import { userKeys } from '@/features/account/queries'

// The console's chrome - Layout, app-sidebar, site-header, nav-user - which is
// the only code in the app that is on screen one hundred percent of the time.
// Four things it got wrong are pinned here, and all four are invisible to an
// eye reading the page:
//
//  1. There was no skip link. The nav is seventeen entries plus a logo and an
//     account menu, and a keyboard user re-tabbed all of them on every
//     navigation to reach the page.
//  2. The sidebar was divs all the way down, so the console's primary
//     navigation was not a landmark and could not be jumped to or skipped.
//  3. Three links claimed to be the current page at once. `<Link>` sets
//     aria-current="page" of its own accord whenever its target is active and
//     matching is prefix-based, so `to="/"` - the logo and the dashboard entry -
//     was active on every route in the app.
//  4. A person's name is data, and the sidebar footer is chrome, which
//     index.css lowercases. Without data-verbatim "Levi van Noort" reads back
//     as "levi van noort", which is the exact example index.css cites.

// Without this a seeded failure renders as pending: React Query optimistically
// resets a failed query when an observer mounts.
const RETRYLESS = { retry: false, retryOnMount: false } as const

// Every route any of the three components links to. An unknown `to` throws into
// the router's boundary, which renders an empty string and would satisfy every
// `not.toContain` below without rendering a console at all.
const ROUTES = [
  '/',
  '/agents',
  '/agents/$agentId',
  '/patch',
  '/jobs',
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
] as const

// AuthProvider decodes the account out of the Authorization cookie at
// construction, so the signed-in person only exists here if the document does.
// The payload is a real (unsigned) JWT body because that is what the console
// reads - nothing in the client verifies the signature, the server does.
function token(claims: Record<string, unknown>): string {
  return `header.${btoa(JSON.stringify(claims))}.signature`
}

const LEVI = token({
  user_id: 'u-1',
  organisation_id: 'o-1',
  email: 'vannoort.levi@protonmail.com',
  role: 'owner',
  first_name: 'Levi',
  last_name: 'van Noort',
})

// An account the controlplane minted with nothing readable on it: auth.tsx
// defaults both name claims to '', and a token without an email claim leaves
// that undefined.
const ANONYMOUS = token({ user_id: 'u-2', organisation_id: 'o-1', role: 'member' })

function withDocument<T>(cookie: string, run: () => T): T {
  const had = 'document' in globalThis
  if (!had)
    Object.defineProperty(globalThis, 'document', {
      value: { cookie: `Authorization=${cookie}` },
      configurable: true,
    })
  try {
    return run()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

type Patch = 'on' | 'off' | 'loading' | 'failed'

async function render({
  path = '/',
  cookie = LEVI,
  patch = 'off',
}: { path?: string; cookie?: string; patch?: Patch } = {}): Promise<string> {
  const client = new QueryClient({ defaultOptions: { queries: RETRYLESS } })

  // The avatar read. Seeded rather than left pending so no observer anywhere in
  // the tree is tempted to reach for the network.
  client.setQueryData(userKeys.current, { avatar: '', avatar_color: '' })

  if (patch === 'failed') {
    await client.prefetchQuery({
      queryKey: patchKeys.vulnerabilities(),
      queryFn: () => Promise.reject(new Error('the controlplane is unreachable')),
    })
  } else if (patch !== 'loading') {
    client.setQueryData(patchKeys.vulnerabilities(), { enabled: patch === 'on' })
  }

  const rootRoute = createRootRoute({ component: Layout })
  const router = createRouter({
    routeTree: rootRoute.addChildren(
      ROUTES.map((route) => createRoute({ getParentRoute: () => rootRoute, path: route })),
    ),
    history: createMemoryHistory({ initialEntries: [path] }),
  })
  await router.load()

  const markup = withDocument(cookie, () =>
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

  // A thrown render is an empty string inside the router's boundary, and an
  // empty string satisfies every absence assertion in this file.
  expect(markup.length).toBeGreaterThan(2000)
  return markup
}

// The console's own navigation landmark, isolated from the header's breadcrumb
// (which is a <nav> too) and from the footer's account menu, so "how many links
// claim to be the current page" is asked of one region at a time.
function consoleNav(markup: string): string {
  const from = markup.indexOf('<nav aria-label="console"')
  expect(from).toBeGreaterThan(-1)
  return markup.slice(from, markup.indexOf('</nav>', from))
}

// Every anchor in a region that carries aria-current="page", by href. Both
// attribute orders have to be tolerated: TanStack spreads its own active props
// last, so on a genuinely-active link the attribute can be emitted before href.
function currentPages(region: string): string[] {
  return [...region.matchAll(/<a\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => tag.includes('aria-current="page"'))
    .map((tag) => /href="([^"]*)"/.exec(tag)?.[1] ?? '')
}

describe('the console shell', () => {
  it('puts a skip link ahead of the navigation it skips', async () => {
    const markup = await render()

    expect(markup).toContain('href="#console-content"')
    expect(markup).toContain('skip to content')
    // Ahead of the nav in document order, or it is not a skip link - it is one
    // more thing to tab past.
    expect(markup.indexOf('skip to content')).toBeLessThan(
      markup.indexOf('<nav aria-label="console"'),
    )
    // And it has somewhere to land.
    expect(markup).toContain('id="console-content"')
  })

  it('has the three landmarks a screen reader navigates by', async () => {
    const markup = await render()

    // One main, not two: the outlet's container sits inside SidebarInset's
    // <main> rather than declaring a second one.
    expect(markup.match(/<main\b/g) ?? []).toHaveLength(1)
    expect(markup).toContain('<header')
    // Named, because the breadcrumb is a navigation landmark too and two
    // unnamed ones are indistinguishable in a landmark list.
    expect(markup).toContain('<nav aria-label="console"')
    expect(markup).toContain('aria-label="breadcrumb"')
  })

  it('names each nav group from the label above it', async () => {
    const nav = consoleNav(await render())

    for (const group of ['fleet', 'configuration', 'access']) {
      expect(nav).toContain(`id="nav-group-${group}"`)
      expect(nav).toContain(`aria-labelledby="nav-group-${group}"`)
    }
  })

  // aria-busy belongs to the container whose content is swapped, and the router
  // has answered by the time anything renders, so the honest reading at rest is
  // "false" - not a missing attribute, which reads the same but says nothing.
  it('reports the content area as settled once the route has loaded', async () => {
    const markup = await render()

    expect(markup).toMatch(/id="console-content"[^>]*aria-busy="false"/)
    expect(markup).not.toContain('loading the next page')
  })
})

describe('the sidebar entry for the open route', () => {
  it.each([
    ['/', 'dashboard', '/'],
    ['/agents', 'agents', '/agents'],
    // A detail route is still inside its section. The old prefix match got this
    // one right...
    ['/agents/a-1', 'agents', '/agents'],
    ['/access/audit', 'audit', '/access/audit'],
    ['/orchestration-runs', 'runs', '/orchestration-runs'],
    ['/automation', 'automation', '/automation'],
    ['/automation/schedules', 'automation', '/automation'],
    // ...and these three wrong: a reactor, an orchestration and a schedule each
    // have a top-level detail route that no sidebar entry points at, so nothing
    // was lit at all while the header's trail said "automation".
    ['/reactors/r-1', 'automation', '/automation'],
    ['/orchestrations/o-1', 'automation', '/automation'],
    ['/schedules/s-1', 'automation', '/automation'],
    ['/settings', 'settings', '/settings'],
  ])('is the only current page on %s', async (path, _title, href) => {
    const nav = consoleNav(await render({ path }))

    expect(currentPages(nav)).toEqual([href])
  })

  // The bug the whole derivation exists for, stated on its own: `to="/"` is a
  // prefix of every route, so the router's own active state made the dashboard
  // entry and the logo above it current on every page in the console.
  it('is never the dashboard on a route that is not the dashboard', async () => {
    for (const path of ['/agents', '/settings', '/access/users', '/reactors/r-1']) {
      const markup = await render({ path })

      expect(currentPages(consoleNav(markup))).not.toContain('/')
      // The logo is above the nav, so it is checked against the whole document.
      expect(currentPages(markup).filter((href) => href === '/')).toHaveLength(0)
    }
  })

  // Colour is never the only carrier: the entry also grows a rule down its left
  // edge, which is what data-active drives.
  it('marks the current entry with more than a tint', async () => {
    const nav = consoleNav(await render({ path: '/agents' }))

    expect(nav).toContain('data-active="true"')
    expect(nav).toContain('data-active:before:bg-sidebar-foreground')
  })
})

// The sidebar's one conditional entry, and its own version of the honest-pending
// rule: the patch feature is off unless the deployment turned it on, and an
// entry pointing at a page that will answer "not found" reads as a broken
// console rather than as a feature nobody enabled.
describe('the patch entry', () => {
  it.each([
    ['loading', false],
    ['failed', false],
    ['off', false],
    ['on', true],
  ] as const)('is %s -> %s', async (patch, offered) => {
    const nav = consoleNav(await render({ patch }))

    expect(nav.includes('href="/patch"')).toBe(offered)
  })
})

// The trail, whose last crumb is the current page - except on a detail route,
// where the trail deliberately stops at the section (the entity's name is the
// page's own heading, and the header would have to wait on a query to know it).
// Nothing in the trail is ever a route param, so nothing here needs
// data-verbatim; the segments are the console's own vocabulary out of
// lib/navigation.
function breadcrumb(markup: string): string {
  const from = markup.indexOf('aria-label="breadcrumb"')
  expect(from).toBeGreaterThan(-1)
  return markup.slice(from, markup.indexOf('</nav>', from))
}

describe('the header trail', () => {
  it('marks the page itself, and only when the trail reaches it', async () => {
    const list = breadcrumb(await render({ path: '/agents' }))

    expect(list.match(/aria-current="page"/g) ?? []).toHaveLength(1)
    // The last crumb is the page, so it is a span and not a link to itself.
    expect(currentPages(list)).toEqual([])
  })

  // What the router did on its own: "agents" links to /agents, /agents is a
  // prefix of /agents/a-1, so the crumb pointing back at the list the operator
  // has just left announced itself as the page they are on.
  it('never marks a crumb that leads somewhere else as the current page', async () => {
    for (const path of ['/agents/a-1', '/reactors/r-1', '/orchestrations/o-1']) {
      const list = breadcrumb(await render({ path }))

      expect(currentPages(list)).toEqual([])
      expect(list).not.toContain('aria-current="page"')
    }
  })

  // The header is a fixed-height row, so the longest trail the console can
  // produce has to be held on one line rather than wrap out of it, and the
  // segments need somewhere to truncate.
  it('holds the longest trail on one line', async () => {
    const list = breadcrumb(await render({ path: '/automation/orchestrations' }))

    expect(list).toContain('flex-nowrap')
    expect(list).toContain('min-w-0')
    expect(list).toContain('truncate')
    expect(list.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain(
      'configuration automation orchestrations',
    )
  })
})

describe('the signed-in account in the sidebar footer', () => {
  it('keeps the casing of the name it was given', async () => {
    const markup = await render()

    // The name, inside a data-verbatim box, which is the only thing standing
    // between it and index.css lowercasing the chrome it sits in.
    expect(markup).toMatch(/data-verbatim[^>]*>\s*<span[^>]*>Levi van Noort</)
    expect(markup).not.toContain('levi van noort')
    expect(markup).toContain('vannoort.levi@protonmail.com')
  })

  it('says something honest for an account with no name and no address', async () => {
    const markup = await render({ cookie: ANONYMOUS })

    expect(markup).toContain('signed-in account')
    // What it used to render: `[''].filter(Boolean).join(' ') || undefined`.
    expect(markup).not.toContain('undefined')
    // And no empty second line under it either.
    expect(markup).not.toMatch(/<span class="truncate text-ui[^"]*"><\/span>/)
  })

  // Radix renders the menu's content only once it is open, and there is no DOM
  // here to open it with, so what can be pinned is the trigger: real menu
  // semantics on a real <button>, which is what makes the items inside
  // keyboard-reachable at all. The items themselves (an anchor to /account, a
  // sign-out that keeps the menu open while the request is in flight) are
  // unreachable from a static render.
  it('opens the account menu from a button with menu semantics', async () => {
    const markup = await render()

    expect(markup).toMatch(/<button[^>]*aria-haspopup="menu"/)
    expect(markup).toContain('aria-expanded="false"')
  })
})
