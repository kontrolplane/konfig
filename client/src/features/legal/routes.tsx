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
export const publicTermsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/legal/terms',
  component: lazyRouteComponent(() => import('./views/public'), 'Terms'),
})

export const publicPrivacyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/legal/privacy',
  component: lazyRouteComponent(() => import('./views/public'), 'Privacy'),
})

export const publicLegalRoutes = [publicTermsRoute, publicPrivacyRoute]
