import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const sourceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/source',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})
