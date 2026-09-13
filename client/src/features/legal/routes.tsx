// Legal has two shapes: the in-app page under the shell, and the standalone
// public documents linked from the login screen, which have to render before a
// session exists and so hang off the root rather than off appRoute.

import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute, rootRoute } from '@/app/routes'

export const legalRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/legal',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})

// Public, pre-auth. Each document on its own standalone page outside the shell.
// The document bodies ride in the lazy chunk with the page that renders them, so
// a signed-in user who never opens the terms never downloads them.
//
// Both routes used to point at one views/public.tsx, which imported both
// documents from a single 641-line content.tsx - so the split bought nothing
// between the two documents and /legal/terms shipped the privacy policy as
// well. Each route now names its own module, each of which imports only the one
// document it renders.
export const publicTermsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/legal/terms',
  component: lazyRouteComponent(() => import('./views/terms'), 'Terms'),
})

export const publicPrivacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/legal/privacy',
  component: lazyRouteComponent(() => import('./views/privacy'), 'Privacy'),
})

export const publicLegalRoutes = [publicTermsRoute, publicPrivacyRoute]
