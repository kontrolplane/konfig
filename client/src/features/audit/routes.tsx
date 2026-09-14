import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const auditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/audit',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})
