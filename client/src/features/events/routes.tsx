import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'

// The tail's filter and its open event, carried in the URL.
//
// `unchanged` is the odd one: the page hides converges that changed nothing by
// default, so the *absence* of the key is the default reading and `unchanged=1`
// means "show them too". Naming it after the thing being revealed rather than
// after the toggle's internal `hideUnchanged` keeps a shared link readable -
// `/events?unchanged=1` says what you will see.
export interface EventsSearch {
  q?: string
  category?: string
  unchanged?: boolean
  // The id of the event whose dialog is open. The tail holds only the most
  // recent MAX_EVENTS in memory and history is replayed rather than queryable,
  // so a link to an event that has since scrolled out opens the page with no
  // dialog - see the note at the `selected` lookup in views/View.tsx.
  event?: string
}

export const eventsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/events',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
  // The filter lives in the URL for the same reason the fleet list's does: an
  // incident is a conversation, and "the beacons mentioning nginx" or "this
  // event" has to be something you can paste into it. The tail previously kept
  // all four of these in useState, so every one of them was unaddressable -
  // including the dialog, which is the single thing an operator most wants to
  // hand to a colleague.
  // Every key optional, so a plain <Link to="/events"> stays valid: a filter is
  // something a link may carry, never something it must.
  validateSearch: (search: Record<string, unknown>): EventsSearch => {
    const parsed: EventsSearch = {}
    if (typeof search.q === 'string' && search.q) parsed.q = search.q
    if (typeof search.category === 'string' && search.category) parsed.category = search.category
    if (typeof search.event === 'string' && search.event) parsed.event = search.event
    // A query string is text, so the boolean arrives as one of several spellings
    // depending on who wrote the link; anything else is the default rather than
    // an error, since a filter must never be the reason a page fails to load.
    const unchanged = search.unchanged
    if (unchanged === true || unchanged === 'true' || unchanged === '1') parsed.unchanged = true
    return parsed
  },
})
