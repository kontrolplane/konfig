import { describe, expect, it } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  isRedirect,
  RouterProvider,
} from '@tanstack/react-router'

import { ApiError, TRANSPORT_STATUS } from '@/lib/api'
import { DetailError } from '@/components/Detail'
import { NotFound } from '@/pages/NotFound'
import { router } from '@/router'

import { AppError } from './AppError'
import { appRoute } from './routes'
import { safeRedirect } from './public-routes'
import { queryClient, shouldRetryRead } from './query-client'

// The application's global resilience posture: the retry policy every read
// inherits, the error boundary that stops one bad render taking the console
// down, and the auth gate's handling of where the visitor was going.
//
// None of this is visible on any page, which is exactly why it went missing.

// ---------------------------------------------------------------------------
// Rendering helpers
// ---------------------------------------------------------------------------

// Both components under test use <Link>, so they need a router around them.
// The second route is "/" - the way out each of them offers - because the
// router resolves a `to` at render and an unknown one throws, and a throw
// renders as an empty string that would satisfy every assertion below.
async function render(node: ReactNode, at = '/x'): Promise<string> {
  const rootRoute = createRootRoute()
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: at, component: () => node }),
      createRoute({ getParentRoute: () => rootRoute, path: '/' }),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  })
  await router.load()

  const markup = renderToStaticMarkup(<RouterProvider router={router} />)
  expect(markup.length).toBeGreaterThan(200)
  return markup
}

const text = (markup: string) =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;|&rsquo;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')

// ---------------------------------------------------------------------------
// The retry policy
// ---------------------------------------------------------------------------

// Asserted against the function rather than through a query, because the thing
// that was wrong was a duration: v5's three retries with exponential backoff
// put seven seconds of skeleton in front of every error panel in the console.
// Proving that through React Query means waiting out real timers.
describe('the read retry policy', () => {
  // The status codes whose whole meaning is that this request will fail the
  // same way forever. 401 is the one that matters most: lib/api clears the
  // cookie and navigates to /login on it, so a retry fires another request at
  // a document that is already leaving.
  it.each([401, 403, 404, 400, 409, 422])('never retries a %i', (status) => {
    expect(shouldRetryRead(0, new ApiError(status, 'refused'))).toBe(false)
  })

  // ...and it is not that it never retries anything, which is the cheap way to
  // pass the assertion above. A controlplane that is restarting, or a dropped
  // connection, is worth exactly one more attempt.
  it('retries a transport failure and a 5xx once, then stops', () => {
    for (const error of [
      new ApiError(TRANSPORT_STATUS, 'could not reach the controlplane', { kind: 'transport' }),
      new ApiError(503, 'unavailable'),
    ]) {
      expect(shouldRetryRead(0, error)).toBe(true)
      expect(shouldRetryRead(1, error)).toBe(false)
    }
  })

  // An error that is not an ApiError did not come from the network - it is a
  // bug in a select or a transform - and retrying runs into the identical bug
  // again while the operator watches a skeleton.
  it('does not retry a plain error', () => {
    expect(shouldRetryRead(0, new Error('cannot read properties of undefined'))).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// The error boundary
// ---------------------------------------------------------------------------

// TanStack v1 only wraps a match in a CatchBoundary when that match resolves an
// error component (route.options.errorComponent ?? router.options
// .defaultErrorComponent). Every route in this app resolved neither, so a render
// error in any page unmounted the console to a white screen.
//
// This asserts the resolution rather than the option, because the option alone
// is not the promise: a feature route is free to bring its own errorComponent,
// and what has to stay true is that no route in the tree resolves nothing.
describe('every route has an error boundary', () => {
  it('resolves an error component for each route in the assembled tree', () => {
    const ids = Object.keys(router.routesById)
    expect(ids.length).toBeGreaterThan(30)

    const bare = ids.filter((id) => {
      const route = router.routesById[id as keyof typeof router.routesById]
      return !(route.options.errorComponent ?? router.options.defaultErrorComponent)
    })
    expect(bare).toEqual([])
  })

  // The other half: the default is the console's own component and not
  // TanStack's built-in ErrorComponent, which renders the raw message and no
  // way out of the page it replaced.
  it('uses the console error page as the default', () => {
    expect(router.options.defaultErrorComponent).toBe(AppError)
  })

  // §8: a pendingComponent would swap a whole page for a generic spinner on the
  // way in, over in-page skeletons that are already shaped like the layout.
  it('adds no default pending component', () => {
    expect(router.options.defaultPendingComponent).toBeUndefined()
  })

  // Every page is a lazy chunk, so without intent preloading each first visit
  // to a page waits a round trip for its code after the click.
  it('preloads route chunks on intent', () => {
    expect(router.options.defaultPreload).toBe('intent')
  })
})

describe('the error page', () => {
  it('says the page could not render, and offers both ways out', async () => {
    const body = text(await render(<AppError error={new Error('boom')} reset={() => {}} />))

    expect(body).toContain('this page could not be displayed')
    expect(body).toContain('try again')
    expect(body).toContain('back to dashboard')
  })

  // The message verbatim, because it is the only thing an operator can carry
  // into a bug report - and a boundary that swallows it leaves them with
  // nothing to report.
  it('shows the error message it was handed', async () => {
    const markup = await render(
      <AppError
        error={new Error("cannot read properties of undefined (reading 'id')")}
        reset={() => {}}
      />,
    )

    expect(text(markup)).toContain("cannot read properties of undefined (reading 'id')")
    expect(markup).toContain('data-verbatim')
  })

  // A way to carry the message out without selecting it, and only when there
  // is a message to carry: an error thrown with an empty one has nothing to
  // copy, and a copy button that copies nothing is a control that lies.
  it('offers to copy the message, and only when there is one', async () => {
    expect(text(await render(<AppError error={new Error('boom')} reset={() => {}} />))).toContain(
      'copy error',
    )
    expect(text(await render(<AppError error={new Error('')} reset={() => {}} />))).not.toContain(
      'copy error',
    )
  })

  // The distinction §8 is about, and the reason this is not just another error
  // panel: DetailError means "the controlplane did not answer", which is a
  // statement about the controlplane and is usually true. A render error is
  // ours, and naming the controlplane for it sends the operator to go and
  // check a service that is working - the same wrong turn ListError exists to
  // stop a list making about an empty repo.
  it('does not blame the controlplane the way the in-page error does', async () => {
    const boundary = text(await render(<AppError error={new Error('boom')} reset={() => {}} />))
    const inPage = text(await render(<DetailError />))

    expect(inPage).toContain('controlplane')
    expect(boundary).not.toContain('controlplane')
    expect(boundary).not.toBe(inPage)
  })
})

// ---------------------------------------------------------------------------
// Not found
// ---------------------------------------------------------------------------

describe('the not-found page', () => {
  // "page not found" alone does not say which reading it is - a typo, or a
  // console that lost a route - and the requested path is the only thing that
  // separates them.
  it('echoes the path that was asked for, with its own casing', async () => {
    const markup = await render(<NotFound />, '/Agents/Web-01')

    expect(text(markup)).toContain('/Agents/Web-01')
    // Not lowercased on the way in: the path is the visitor's string, and
    // /agents/web-01 is a different (and here, real) route.
    expect(text(markup)).not.toContain('/agents/web-01')
    expect(markup).toContain('data-verbatim')
  })

  // Distinct from the error boundary, which is the pair §8 cares about:
  // "there is nothing here" and "we could not render what is here" send an
  // operator to two different places.
  it('reads differently from the error page', async () => {
    const notFound = text(await render(<NotFound />))
    const boundary = text(await render(<AppError error={new Error('boom')} reset={() => {}} />))

    expect(notFound).toContain('page not found')
    expect(notFound).not.toContain('could not be displayed')
    expect(boundary).not.toContain('page not found')
  })
})

// ---------------------------------------------------------------------------
// The auth gate
// ---------------------------------------------------------------------------

// currentAccount() reads document.cookie. There is no DOM here, so an empty
// cookie jar is the smallest thing that satisfies it - and no cookie is the
// signed-out case this whole block is about.
function withoutSession<T>(run: () => T): T {
  const had = 'document' in globalThis
  if (!had)
    Object.defineProperty(globalThis, 'document', { value: { cookie: '' }, configurable: true })
  try {
    return run()
  } finally {
    if (!had) Reflect.deleteProperty(globalThis as never, 'document')
  }
}

describe('the signed-out redirect', () => {
  // A bookmarked deep link used to become a bare /login, so after signing in
  // the operator landed on the dashboard and had to navigate back to the page
  // the link was for - which, for a link a colleague sent at 3am, was the whole
  // reason the browser was open.
  it('carries where the visitor was going', () => {
    const beforeLoad = appRoute.options.beforeLoad as (args: {
      location: { href: string }
    }) => unknown

    const thrown = withoutSession(() => {
      try {
        beforeLoad({ location: { href: '/agents/web-01?tab=tasks' } })
        return undefined
      } catch (error) {
        return error
      }
    })

    expect(isRedirect(thrown)).toBe(true)
    expect(
      (thrown as { options: { to: string; search: { redirect: string } } }).options,
    ).toMatchObject({ to: '/login', search: { redirect: '/agents/web-01?tab=tasks' } })
  })

  // The router preloads on hover, which runs this gate too. A hovered link
  // after the session expired must not empty the cache under the page still on
  // screen - only the navigation that actually leaves for /login clears it.
  it('clears the cache on a navigation but not on a preload', () => {
    const beforeLoad = appRoute.options.beforeLoad as (args: {
      location: { href: string }
      preload: boolean
    }) => unknown
    const run = (preload: boolean) =>
      withoutSession(() => {
        try {
          beforeLoad({ location: { href: '/agents' }, preload })
        } catch {
          // the redirect; asserted on above
        }
      })

    queryClient.setQueryData(['probe'], 1)
    run(true)
    expect(queryClient.getQueryData(['probe'])).toBe(1)

    run(false)
    expect(queryClient.getQueryData(['probe'])).toBeUndefined()
  })

  // The target comes off the query string, so it is attacker-controlled. A
  // naive check passes both of these and turns the console's sign-in page into
  // an open redirector aimed at a convincing copy of itself.
  //
  // The rest are spellings a prefix check accepts and the browser then rewrites
  // into "//evil.example": it reads a backslash as a slash and strips tabs and
  // newlines before it navigates.
  it.each([
    'https://evil.example/login',
    '//evil.example/login',
    'javascript:alert(1)',
    '/\\evil.example',
    '/\\/evil.example',
    '/\t/evil.example',
    '/\n/evil.example',
    '/%5Cevil.example'.replace('%5C', '\\'),
  ])('refuses to carry %j off-origin', (value) => {
    expect(safeRedirect(value)).toBeUndefined()
  })

  // And it refuses to point at itself, which would be a loop rather than a
  // destination.
  it('refuses /login as a destination', () => {
    expect(safeRedirect('/login')).toBeUndefined()
    expect(safeRedirect('/login?redirect=/agents')).toBeUndefined()
  })

  it('keeps a same-origin path, search and hash', () => {
    expect(safeRedirect('/agents?status=offline#row-3')).toBe('/agents?status=offline#row-3')
  })

  // A percent-encoded backslash is just a character in a path segment - the
  // browser does not decode it into a separator - so it stays on this origin
  // and is allowed through, as the resolved path.
  it('keeps an encoded backslash as the harmless path it is', () => {
    expect(safeRedirect('/%5Cevil.example')).toBe('/%5Cevil.example')
  })

  // Whatever /login ends up in the URL, the route has to accept a visitor who
  // arrived with no search at all - a plain <Link to="/login"> and the sign-out
  // navigation both do.
  it('validates an empty search to an empty destination', () => {
    const validate = loginValidate()
    expect(validate({})).toEqual({})
    expect(validate({ redirect: '/files' })).toEqual({ redirect: '/files' })
  })
})

function loginValidate() {
  const route = router.routesById['/login']
  return route.options.validateSearch as unknown as (
    search: Record<string, unknown>,
  ) => Record<string, unknown>
}

// ---------------------------------------------------------------------------
// The tree
// ---------------------------------------------------------------------------

// §8: every page component is lazy, so a route is a chunk, with two
// deliberate exceptions. This is asserted over the assembled tree rather than
// by reading the feature files, so a route added tomorrow without
// lazyRouteComponent fails here rather than quietly adding a page to the
// initial bundle.
describe('the assembled route tree', () => {
  const EAGER = new Set([
    '__root__', // a bare Outlet, defined inline
    '/app', // the shell, on screen for every authenticated page
    '/app/$', // the catch-all 404, NotFound is already in the entry as the shell's notFoundComponent
  ])

  // Login included: eager, it put the form's zod and react-hook-form in the
  // entry chunk of every signed-in load. main.tsx preloads it when there is no
  // session instead.
  // A wrong top-level address used to match nothing under the pathless shell,
  // so the not-found fell to the root and TanStack drew its bare default "Not
  // Found" with no sidebar. It has to land on the shell's catch-all; and the
  // splat must never shadow a real page.
  it('sends an unknown top-level path to the in-shell catch-all, and nothing real to it', () => {
    const leaf = (path: string) => router.getMatchedRoutes(path)[2]?.id
    expect(leaf('/agnets')).toBe('/app/$')
    expect(leaf('/no/such/page')).toBe('/app/$')
    expect(leaf('/agents')).not.toBe('/app/$')
    expect(leaf('/agents/web-01')).not.toBe('/app/$')
    expect(leaf('/login')).not.toBe('/app/$')
    expect(leaf('/')).not.toBe('/app/$')
  })

  it('loads every page component lazily except the shell', () => {
    const eagerPages = Object.keys(router.routesById).filter((id) => {
      if (EAGER.has(id)) return false
      const route = router.routesById[id as keyof typeof router.routesById]
      const component = route.options.component as undefined | { preload?: unknown }
      // lazyRouteComponent hangs a `preload` on what it returns; a plain
      // component reference has none.
      return !component?.preload
    })

    expect(eagerPages).toEqual([])
  })

  // The routes the shell's own contract depends on. Not the whole tree - that
  // is every feature's business - but these four are the ones this file owns,
  // and a tree assembled without one of them is a section of the console that
  // exists in its feature and is reachable from nowhere.
  it('mounts the public routes outside the shell and the rest inside it', () => {
    const ids = Object.keys(router.routesById)

    for (const id of ['/login', '/invite/$token', '/legal/terms', '/legal/privacy'])
      expect(ids).toContain(id)

    // The authenticated tree hangs off the pathless layout route, so every one
    // of its ids is prefixed. If a feature route ever hangs off rootRoute by
    // mistake it renders with no sidebar and no auth gate, and this is what
    // says so.
    const insideShell = ids.filter((id) => id.startsWith('/app'))
    expect(insideShell.length).toBeGreaterThan(30)
    expect(insideShell).toContain('/app/agents')
    expect(insideShell).toContain('/app/access/audit')
  })
})
