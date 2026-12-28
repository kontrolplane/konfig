// The two routes that are neither a feature's nor the shell's: sign-in, and the
// invitation preview that has to render for someone who has no account yet.
//
// Login is lazy, like every other page. It used to be eager, on the reasoning
// that the first page a signed-out visitor sees cannot afford a chunk request -
// but eager meant the sign-in form's zod schema and react-hook-form rode in the
// entry chunk for everyone, and most loads are by somebody already signed in
// who never sees the form. That was ~90 kB of the 530 kB entry paid on every
// load to save one request on the rarer one.
//
// The request it costs is not left to the router to discover: main.tsx calls
// `preloadLogin()` before it renders anything when there is no session, so the
// chunk is in flight in parallel with react mounting instead of after it.

import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { rootRoute } from '@/app/routes'

const LoginPage = lazyRouteComponent(() => import('@/pages/Login'), 'Login')

// Start fetching the sign-in page now. lazyRouteComponent memoises the import,
// so the route's own load later resolves from the same promise rather than
// issuing a second request.
export function preloadLogin(): void {
  void LoginPage.preload?.()
}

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
  component: LoginPage,
})

// Public invitation preview: viewable signed-out (prompts sign-in to accept).
export const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite/$token',
  component: lazyRouteComponent(() => import('@/features/access/invite/View'), 'View'),
})
