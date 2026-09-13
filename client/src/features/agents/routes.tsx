import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

// The agents list's filter, carried in the URL.
export interface AgentSearch {
  q?: string
  status?: string
  // The page index, 1-based in the URL so a shared link reads the way the pager
  // does. Beside `q` and `status` rather than in component state, for the same
  // reason they are: "the third page of the unreachable hosts" is a place, and a
  // place in this console is a URL.
  page?: number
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
    // Only a real page beyond the first survives the parse: a hand-edited
    // `?page=0`, `?page=-3` or `?page=banana` becomes no page at all rather than
    // a list the pager cannot render.
    const page = Number(search.page)
    if (Number.isInteger(page) && page > 1) parsed.page = page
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

// Which task's report is open, carried in the URL.
export interface AgentTasksSearch {
  task?: string
}

export const agentTasksRoute = createRoute({
  getParentRoute: () => agentDetailRoute,
  path: 'tasks',
  component: lazyRouteComponent(() => import('./views/$agentId/tasks/View'), 'View'),
  // The open report used to live in `useState<Task | null>`, which meant a
  // failing converge had no address: it could not be sent to a colleague, the
  // back button did not close it, and a reload lost it. A converge report is
  // exactly the thing that gets pasted into an incident channel, so it gets a
  // link.
  validateSearch: (search: Record<string, unknown>): AgentTasksSearch =>
    typeof search.task === 'string' && search.task ? { task: search.task } : {},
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
