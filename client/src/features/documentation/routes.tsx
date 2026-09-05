import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const documentationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/documentation',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})
