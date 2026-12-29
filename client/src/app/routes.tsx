// The routes every feature hangs off.
//
// These live here rather than in router.tsx so a feature can declare its own
// routes without importing the file that assembles them - router.tsx imports
// every feature, so a feature importing router.tsx back would be a cycle.
//
// Keeping `appRoute` a concrete exported route rather than passing a parent into
// a factory is what preserves TanStack's type inference: `<Link to="/agents">`
// and a typed `useSearch()` only work when the tree is statically assembled from
// known route objects, and that is most of the point of using this router.

import { createRootRoute, createRoute, redirect, Outlet } from '@tanstack/react-router'

import { Layout } from '@/components/Layout'
import { currentAccount } from '@/lib/auth'
import { NotFound } from '@/pages/NotFound'
import { queryClient } from '@/app/query-client'

// The root is a bare outlet; the app shell + auth gate live in the layout route
// below, so /login and /invite/$token can render outside the shell.
export const rootRoute = createRootRoute({ component: () => <Outlet /> })

// Pathless layout route: gates everything below it on the auth cookie and
// renders the app shell. notFoundComponent keeps the 404 inside the shell for
// signed-in users (signed-out visitors are redirected to login by beforeLoad).
export const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: ({ location, preload }) => {
    if (currentAccount()) return

    // This is the only point at which the running app learns there is no
    // session, so it is where the previous one's data has to go. Nothing else
    // clears it: signing out navigates here client-side (nav-user calls
    // `navigate({ to: '/login' })`), so without this the whole fleet, every
    // profile and the audit log an operator just read stay in memory, and a
    // token that expires mid-session leaves them there for the next person at
    // the keyboard.
    //
    // Not on a preload, though. The router preloads on intent, which runs this
    // gate for a <Link> the operator merely hovered; if the session expired a
    // moment ago that would empty the cache out from under the page still on
    // screen. A preload's redirect goes nowhere, so the clear waits for the
    // navigation that actually leaves.
    if (!preload) queryClient.clear()

    // Carry where they were going. A bookmarked deep link to an agent used to
    // become a bare /login, so after signing in the operator landed on the
    // dashboard and had to navigate back to the page the link was for - and the
    // link they were sent by a colleague at 3am was the whole point of opening
    // the browser. `location.href` is path + search + hash, so a filtered fleet
    // view survives too; loginRoute validates it before it is trusted.
    throw redirect({ to: '/login', search: { redirect: location.href } })
  },
  component: Layout,
  notFoundComponent: NotFound,
})

// The catch-all for an address nothing serves, as a splat route inside the
// shell rather than relying on notFoundComponent alone.
//
// notFoundComponent above only covers a path that matched into the shell and
// then ran out - /agents/web-01/nonsense. A wrong top-level address, /agnets,
// matches no child of this pathless route, so the router never entered it: the
// not-found landed on the root, which has no notFoundComponent, and TanStack
// drew its own bare "Not Found" on an empty page, no sidebar, no way back, and
// a tab titled "konfig". A splat ranks below every real route, so it only ever
// catches what nothing else would, and sitting under this route it is behind
// the same auth gate and inside the same shell as every other page.
//
// Eager, not lazy: NotFound is already in the entry chunk as the
// notFoundComponent above, so lazy-loading it here would add a request and
// save nothing.
export const catchAllRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '$',
  component: NotFound,
})
