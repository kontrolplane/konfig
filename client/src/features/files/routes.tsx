import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const filesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/files',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})
