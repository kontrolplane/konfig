// Reactors, orchestrations, and schedules share one "automation" hub with tabs,
// mirroring that they are one runtime-behaviour section declared in git.
//
// The hub lives here rather than in any of the three because it belongs to none
// of them: it is the tab strip they appear under. Each one's list view is still
// its own feature's, imported as the tab's component; each one's full-page
// detail route lives with the feature, since that is where the page is.

import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

const automationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/automation',
  component: lazyRouteComponent(() => import('./views/Layout'), 'Layout'),
})

const automationReactorsRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: '/',
  component: lazyRouteComponent(() => import('@/features/reactors/views/View'), 'View'),
})

const automationOrchestrationsRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: 'orchestrations',
  component: lazyRouteComponent(() => import('@/features/orchestrations/views/View'), 'View'),
})

const automationSchedulesRoute = createRoute({
  getParentRoute: () => automationRoute,
  path: 'schedules',
  component: lazyRouteComponent(() => import('@/features/schedules/views/View'), 'View'),
})

export const automationRoutes = [
  automationRoute.addChildren([
    automationReactorsRoute,
    automationOrchestrationsRoute,
    automationSchedulesRoute,
  ]),
]
