import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

// The agents list's filter, carried in the URL.
export interface AgentSearch {
  q?: string
  status?: string
}

export const agentsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/agents',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
  // The filter lives in the URL, so a filtered fleet view is a link: the
  // dashboard can point at the twelve agents that failed rather than at a bare
  // list of a thousand, and a saved view is a bookmark.
  // Every key optional, so a plain <Link to="/agents"> stays valid: a filter is
  // something a link may carry, never something it must.
  validateSearch: (search: Record<string, unknown>): AgentSearch => {
    const parsed: AgentSearch = {}
    if (typeof search.q === 'string' && search.q) parsed.q = search.q
    if (typeof search.status === 'string' && search.status) parsed.status = search.status
    return parsed
  },
})

// Detail is a layout (header + tabs) wrapping route-based tab children.
const agentDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/agents/$agentId',
  component: lazyRouteComponent(() => import('./views/$agentId/Layout'), 'Layout'),
})

const agentOverviewRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: '/',
  component: lazyRouteComponent(() => import('./views/$agentId/View'), 'View'),
})

const agentTasksRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'tasks',
  component: lazyRouteComponent(() => import('./views/$agentId/tasks/View'), 'View'),
})

const agentStateRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'state',
  component: lazyRouteComponent(() => import('./views/$agentId/state/View'), 'View'),
})

// The inventory this host reported, which is the counterpart to `state`: what it
// actually holds against what it is told to hold.
const agentPackagesRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'packages',
  component: lazyRouteComponent(() => import('./views/$agentId/packages/View'), 'View'),
})

const agentSettingsRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'settings',
  component: lazyRouteComponent(() => import('./views/$agentId/settings/View'), 'View'),
})

export const agentRoutes = [
  agentsRoute,
  agentDetailRoute.addChildren([
    agentOverviewRoute,
    agentTasksRoute,
    agentStateRoute,
    agentPackagesRoute,
    agentSettingsRoute,
  ]),
]
