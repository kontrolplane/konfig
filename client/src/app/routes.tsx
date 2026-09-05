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

// The root is a bare outlet; the app shell + auth gate live in the layout route
// below, so /login and /invite/$token can render outside the shell.
export const rootRoute = createRootRoute({ component: () => <Outlet /> })

// Pathless layout route: gates everything below it on the auth cookie and
// renders the app shell. notFoundComponent keeps the 404 inside the shell for
// signed-in users (signed-out visitors are redirected to login by beforeLoad).
export const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: () => {
    if (!currentAccount()) throw redirect({ to: '/login' })
  },
  component: Layout,
  notFoundComponent: NotFound,
})
