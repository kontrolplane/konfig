// The route tree, assembled from what each feature declares.
//
// This file used to be 342 lines: forty eager page imports and a route
// definition for each, which meant every page in the app shipped in the initial
// bundle whether or not anyone visited it. It imported `lazyRouteComponent` and
// used it exactly once.
//
// Each feature owns its routes now, and every page component behind one is
// lazy, so a route is a chunk. What is left here is the shape of the app: which
// routes are public, which sit under the authenticated shell, and nothing else.
//
// rootRoute and appRoute live in @/app/routes rather than here, so a feature can
// hang a route off them without importing this file back.

import { createRouter } from '@tanstack/react-router'

import { AppError } from '@/app/AppError'
import { appRoute, catchAllRoute, rootRoute } from '@/app/routes'

import { accessRoutes } from '@/features/access/routes'
import { accountRoute } from '@/features/account/routes'
import { agentRoutes } from '@/features/agents/routes'
import { auditRoute } from '@/features/audit/routes'
import { automationRoutes } from '@/features/automation/routes'
import { indexRoute } from '@/features/dashboard/routes'
import { documentationRoute } from '@/features/documentation/routes'
import { eventsRoute } from '@/features/events/routes'
import { filesRoute } from '@/features/files/routes'
import { jobDetailRoute, jobsRoute } from '@/features/jobs/routes'
import { legalRoute, publicLegalRoutes } from '@/features/legal/routes'
import { moduleDetailRoute, modulesRoute } from '@/features/modules/routes'
import { orchestrationRoutes } from '@/features/orchestrations/routes'
import { patchRoute } from '@/features/patch/routes'
import { profileDetailRoute, profilesRoute } from '@/features/profiles/routes'
import { reactorDetailRoute } from '@/features/reactors/routes'
import { scheduleDetailRoute } from '@/features/schedules/routes'
import { settingsRoute } from '@/features/settings/routes'
import { sourceRoute } from '@/features/source/routes'
import { valueDetailRoute, valuesRoute } from '@/features/values/routes'
import { inviteRoute, loginRoute } from '@/app/public-routes'

const routeTree = rootRoute.addChildren([
  // Outside the shell: reachable with no session.
  loginRoute,
  inviteRoute,
  ...publicLegalRoutes,

  // Everything else, behind the auth gate and inside the app shell.
  appRoute.addChildren([
    indexRoute,
    ...agentRoutes,
    patchRoute,
    profilesRoute,
    profileDetailRoute,
    valuesRoute,
    valueDetailRoute,
    modulesRoute,
    moduleDetailRoute,
    ...automationRoutes,
    reactorDetailRoute,
    scheduleDetailRoute,
    ...orchestrationRoutes,
    jobsRoute,
    jobDetailRoute,
    eventsRoute,
    sourceRoute,
    filesRoute,
    ...accessRoutes,
    auditRoute,
    accountRoute,
    settingsRoute,
    documentationRoute,
    legalRoute,
    // Last by convention only - the router ranks a splat below every
    // static and param route regardless of order.
    catchAllRoute,
  ]),
])

// defaultErrorComponent rather than an errorComponent on each route, because
// TanStack only mounts a CatchBoundary around a match that has one: set it per
// route and every feature route that forgot is still a white screen, set it
// here and the forty-odd routes above are covered by construction, including
// the ones another feature adds tomorrow.
//
// It lands on the match that threw, which for a page is the child inside the
// Layout's Outlet - so the sidebar, the header and the way out survive. Only an
// error thrown by the shell itself replaces the shell, which is the right
// degradation for the one case where the shell is what is broken.
//
// Deliberately no defaultPendingComponent: it would swap a whole page for a
// generic spinner on the way in, and every list and detail page here already
// renders a skeleton in the shape of the layout it is about to become.
//
// defaultPreload 'intent' because every page is a lazy chunk, and without it
// the chunk request only starts on click - so each navigation to a page not yet
// visited was click, then a round trip for the chunk (and its own imports),
// then the page's queries. With it, hovering or focusing a <Link> for
// defaultPreloadDelay (50ms) fetches the chunk, which is usually done by the
// time the click lands. No route here has a loader, so a preload fetches code
// only and never fires an API request on a hover; the data still comes from
// the page's queries once it mounts.
export const router = createRouter({
  routeTree,
  defaultErrorComponent: AppError,
  defaultPreload: 'intent',
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
