import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

// The list lives under the /automation hub; the detail is its own full page,
// like an agent's or an orchestration run's.
export const orchestrationDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestrations/$orchestrationId',
  component: lazyRouteComponent(() => import('./views/Detail'), 'View'),
})

export const orchestrationRunsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestration-runs',
  component: lazyRouteComponent(() => import('./orchestration-runs/View'), 'View'),
})

export const orchestrationRunDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/orchestration-runs/$runId',
  component: lazyRouteComponent(() => import('./orchestration-runs/Detail'), 'View'),
})

export const orchestrationRoutes = [
  orchestrationDetailRoute,
  orchestrationRunsRoute,
  orchestrationRunDetailRoute,
]
