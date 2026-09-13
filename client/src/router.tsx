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

import { createRouter, type ErrorComponentProps } from '@tanstack/react-router'
import { AlertTriangleIcon } from 'lucide-react'

import { appRoute, rootRoute } from '@/app/routes'
import { NotFound } from '@/pages/NotFound'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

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

// Every page component behind a route is lazy, so every first visit to a
// section waits on a chunk request. The suspense fallback was `null`: the
// sidebar and header stayed put and the content area simply went empty, for as
// long as the network took. A shape that matches what is coming says "loading"
// where a blank inset says "broken".
//
// defaultPendingMs holds it back long enough that a warm chunk never flashes it,
// and defaultPendingMinMs keeps it on screen long enough to be read once it has
// appeared.
function RoutePending() {
  return (
    <div className="flex flex-1 flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-80" />
      </div>
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  )
}

// The other half of lazy routes: a chunk that 404s - which is what a deploy
// that rotated the bundle hashes does to a tab left open across it - threw
// inside the suspense boundary with no error component above it and took the
// whole console white. The reload is the actual remedy for that case, and it is
// harmless for the rest.
function RouteError({ error }: ErrorComponentProps) {
  return (
    <Alert variant="destructive" role="alert" className="my-8">
      <AlertTriangleIcon aria-hidden />
      <AlertTitle>this page could not be loaded</AlertTitle>
      <AlertDescription className="gap-3">
        <p>{error instanceof Error ? error.message : 'the console could not load this page.'}</p>
        <p>
          if the console was updated while this tab was open, reloading picks up the new version.
        </p>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          reload
        </Button>
      </AlertDescription>
    </Alert>
  )
}

export const router = createRouter({
  routeTree,
  defaultPendingComponent: RoutePending,
  defaultPendingMs: 150,
  defaultPendingMinMs: 300,
  defaultErrorComponent: RouteError,
  // appRoute is a pathless layout route, so an unmatched top-level path never
  // reaches it and its own notFoundComponent never ran for the case people
  // actually hit: a stale link into the console. Without this one TanStack
  // renders an unstyled "Not Found" string on a blank page.
  defaultNotFoundComponent: NotFound,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
