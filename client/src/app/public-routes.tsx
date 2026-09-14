// The two routes that are neither a feature's nor the shell's: sign-in, and the
// invitation preview that has to render for someone who has no account yet.
//
// Login is eager on purpose. It is the first thing a signed-out visitor sees,
// and splitting it would trade a fast first paint for a chunk request on the one
// page that cannot afford one.

import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { rootRoute } from '@/app/routes'
import { Login } from '@/pages/Login'

// Where the visitor was headed before the auth gate sent them here. Optional,
// so a plain `<Link to="/login">` and the sign-out navigation stay valid: it is
// something the URL may carry, never something it must.
export interface LoginSearch {
  redirect?: string
}

// A redirect target off the query string is attacker-controlled, so it is
// narrowed to a path on this origin before anything is allowed to trust it.
// "https://elsewhere/" and the protocol-relative "//elsewhere" both pass a
// naive check and turn the console's sign-in page into an open redirector
// pointed at a convincing credential-harvesting copy of itself. A target of
// /login itself is dropped separately, because honouring it is a loop.
export function safeRedirect(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  if (!value.startsWith('/') || value.startsWith('//')) return undefined
  if (value === '/login' || value.startsWith('/login?') || value.startsWith('/login/'))
    return undefined
  return value
}

export const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  validateSearch: (search: Record<string, unknown>): LoginSearch => {
    const to = safeRedirect(search.redirect)
    return to ? { redirect: to } : {}
  },
  component: Login,
})

// Public invitation preview: viewable signed-out (prompts sign-in to accept).
export const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: lazyRouteComponent(() => import('@/features/access/invite/View'), 'View'),
})
