import type { LinkProps } from '@tanstack/react-router'

// Where a route sits in the console: the trail shown in the header, the
// browser's own title, and - through the route each crumb carries - which
// sidebar entry lights up. One map so the three never disagree, and so every
// page has all of them: a page that names itself only in its heading is hard to
// find again in a tab strip or a history list.
//
// A crumb carries where it leads, which is what site-header used to hold in a
// SEGMENT_ROUTES map of its own. That was a second copy of this table and it had
// drifted three entries behind: 'jobs', 'patch' and 'audit' were trails this
// file produced and that file had never heard of, so /jobs/$jobId rendered
// "jobs" as an unclickable "you are here" pointing at the list the operator was
// *not* on, with no way back to it from the header. A crumb with no route is a
// grouping label - 'fleet', 'configuration' and 'access' head a sidebar group
// rather than a page - and renders as plain text.
//
// Detail routes carry their section's trail, not the entity: the entity's name
// is the page's heading, and the header would have to wait on a query to know it.
export type Crumb = [label: string, to?: LinkProps['to']]

// The automation hub's three tabs, shared by the hub's own routes and by the
// top-level detail routes that are only ever reached through them.
const AUTOMATION: Crumb = ['automation', '/automation']
const REACTORS: Crumb[] = [['configuration'], AUTOMATION, ['reactors', '/automation']]
const ORCHESTRATIONS: Crumb[] = [
  ['configuration'],
  AUTOMATION,
  ['orchestrations', '/automation/orchestrations'],
]
const SCHEDULES: Crumb[] = [['configuration'], AUTOMATION, ['schedules', '/automation/schedules']]

const TRAILS: [prefix: string, trail: Crumb[]][] = [
  ['/agents', [['fleet'], ['agents', '/agents']]],
  ['/patch', [['fleet'], ['patch', '/patch']]],
  ['/jobs', [['fleet'], ['jobs', '/jobs']]],
  ['/orchestration-runs', [['fleet'], ['runs', '/orchestration-runs']]],
  ['/events', [['fleet'], ['events', '/events']]],

  ['/source', [['configuration'], ['source', '/source']]],
  ['/profiles', [['configuration'], ['profiles', '/profiles']]],
  ['/values', [['configuration'], ['values', '/values']]],
  ['/modules', [['configuration'], ['modules', '/modules']]],
  ['/files', [['configuration'], ['files', '/files']]],
  // The automation entities live under their own top-level detail routes, so
  // they are mapped back onto the tab they are reached from.
  ['/automation/orchestrations', ORCHESTRATIONS],
  ['/automation/schedules', SCHEDULES],
  ['/automation', REACTORS],
  ['/reactors', REACTORS],

  ['/orchestrations', ORCHESTRATIONS],
  ['/schedules', SCHEDULES],

  ['/access/organisation', [['access'], ['organisation', '/access/organisation']]],
  ['/access/users', [['access'], ['users', '/access/users']]],
  ['/access/audit', [['access'], ['audit', '/access/audit']]],

  ['/settings', [['settings', '/settings']]],
  ['/documentation', [['documentation', '/documentation']]],
  ['/account', [['account', '/account']]],
  ['/legal', [['legal', '/legal']]],
]

export function pageTrail(pathname: string): Crumb[] {
  if (pathname === '/') return [['dashboard', '/']]
  const match = TRAILS.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))
  return match ? match[1] : []
}

// The document title for a route: the page, then the product, so a tab is
// readable when it is narrow.
export function pageTitle(pathname: string): string {
  const trail = pageTrail(pathname)
  const last = trail[trail.length - 1]
  return last ? `${last[0]} · konfig` : 'konfig'
}
