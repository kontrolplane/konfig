import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const profilesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/profiles',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
})

export const profileDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/profiles/$profileId',
  component: lazyRouteComponent(() => import('./views/Detail'), 'View'),
})
