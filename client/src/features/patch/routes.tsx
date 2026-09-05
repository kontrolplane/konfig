import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const patchRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/patch',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})
