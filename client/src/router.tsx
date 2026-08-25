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

import { appRoute, rootRoute } from '@/app/routes'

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
  ]),
])

export const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
