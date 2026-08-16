// The two routes that are neither a feature's nor the shell's: sign-in, and the
// invitation preview that has to render for someone who has no account yet.
//
// Login is eager on purpose. It is the first thing a signed-out visitor sees,
// and splitting it would trade a fast first paint for a chunk request on the one
// page that cannot afford one.

import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { rootRoute } from '@/app/routes'
import { Login } from '@/pages/Login'

export const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: Login,
})

// Public invitation preview: viewable signed-out (prompts sign-in to accept).
export const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: lazyRouteComponent(() => import('@/features/access/invite/View'), 'View'),
})
