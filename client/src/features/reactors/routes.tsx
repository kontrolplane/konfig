import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

// The list lives under the /automation hub; the detail is its own full page,
// like an agent's or an orchestration run's.
export const reactorDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/reactors/$reactorId',
  component: lazyRouteComponent(() => import('./views/Detail'), 'View'),
})
