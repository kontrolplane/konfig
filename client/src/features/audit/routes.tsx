import { createRoute, lazyRouteComponent } from '@tanstack/react-router'

import { appRoute } from '@/app/routes'
import { AUDIT_WINDOWS, type AuditWindow } from './audit'

// The audit log's filter, its page, and its open entry, carried in the URL.
//
// `page` is 1-indexed here and 0-indexed inside the view: the pager is a human
// control and "page 0" in a link a colleague is reading is a bug report waiting
// to happen. The conversion is one line at each end of the view.
export interface AuditSearch {
  q?: string
  action?: string
  since?: AuditWindow
  page?: number
  // The id of the entry whose dialog is open, so "this is the denial I meant"
  // is a link rather than a screenshot. Only addressable while the entry is on
  // the fetched page - see the note at the `selected` lookup in views/View.tsx.
  entry?: string
}

function toWindow(value: unknown): AuditWindow | undefined {
  const match = AUDIT_WINDOWS.find((w) => w.value === value)
  return match ? match.value : undefined
}

export const auditRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/access/audit',
  component: lazyRouteComponent(() => import('./views/View'), 'View'),
  // The same reasoning as the fleet list and the event tail: a review of an
  // incident is written down somewhere, and "every secrets.reveal in the last 24
  // hours" has to survive being pasted into it. All four filters lived in
  // useState, so the log had exactly one address no matter what was on screen.
  // Every key optional, so a plain <Link to="/access/audit"> stays valid.
  validateSearch: (search: Record<string, unknown>): AuditSearch => {
    const parsed: AuditSearch = {}
    if (typeof search.q === 'string' && search.q) parsed.q = search.q
    if (typeof search.action === 'string' && search.action) parsed.action = search.action
    if (typeof search.entry === 'string' && search.entry) parsed.entry = search.entry
    // Validated against the windows we offer rather than passed through: the
    // value reaches the controlplane as a `since` filter, and an unknown window
    // would silently become "all time" after a fetch rather than before one.
    const since = toWindow(search.since)
    if (since && since !== 'all') parsed.since = since
    // A page number arrives as text. Anything that is not a whole page past the
    // first is simply the first page; Pagination already clamps the far end
    // against a total it is the only one to know.
    const page = Number(search.page)
    if (Number.isInteger(page) && page > 1) parsed.page = page
    return parsed
  },
})
