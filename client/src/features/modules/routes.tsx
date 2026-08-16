import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const modulesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/modules',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})

export const moduleDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/modules/$moduleId',
  component: lazyRouteComponent(() => import('./views/Detail'), 'View'),
})
