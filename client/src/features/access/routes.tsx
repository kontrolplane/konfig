import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

export const accessOrganisationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/organisation',
  component: lazyRouteComponent(() => import('./views/organisation/View'), 'View'),
})

export const accessUsersRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/users',
  component: lazyRouteComponent(() => import('./views/users/View'), 'View'),
})

export const accessRoutes = [accessOrganisationRoute, accessUsersRoute]
