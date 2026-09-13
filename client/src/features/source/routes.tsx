import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

// What the GitHub App round-trip comes back with.
//
// The setup callback redirects here rather than rendering a bare error page of
// its own, so the outcome of an install arrives as search params and the page
// reports it. It is declared on the route because the view used to read it with
// `new URLSearchParams(window.location.search)` and then clear it with
// `window.history.replaceState`: the router owns this route's search state, so
// rewriting the address bar behind its back left the two disagreeing, and every
// read was untyped.
// Both keys optional, so a plain <Link to="/source"> stays valid: these are
// something the GitHub redirect carries, never something a link must.
export interface SourceSearch {
  connected?: boolean
  error?: string
}

export const sourceRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/source',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
  validateSearch: (search: Record<string, unknown>): SourceSearch => {
    const parsed: SourceSearch = {}
    // GitHub returns `?connected=1`; a boolean survives a round trip through the
    // router's own serialisation, so both spellings are accepted.
    if (search.connected === true || search.connected === '1' || search.connected === 'true') {
      parsed.connected = true
    }
    if (typeof search.error === 'string' && search.error) parsed.error = search.error
    return parsed
  },
})
