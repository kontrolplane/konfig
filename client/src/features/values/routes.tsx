import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const valuesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/values',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})

export const valueDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/values/$valueId',
  component: lazyRouteComponent(() => import('./views/Detail'), 'View'),
})
