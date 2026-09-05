// Where a route sits in the console, as the trail shown in the header and the
// browser's own title. One map so the two never disagree, and so every page has
// both: a page that names itself only in its heading is hard to find again in a
// tab strip or a history list.
//
// Detail routes carry their section's trail, not the entity: the entity's name
// is the page's heading, and the header would have to wait on a query to know it.
const TRAILS: [prefix: string, trail: string[]][] = [
  ['/agents', ['fleet', 'agents']],
  ['/patch', ['fleet', 'patch']],
  ['/jobs', ['fleet', 'jobs']],
  ['/orchestration-runs', ['fleet', 'runs']],
  ['/events', ['fleet', 'events']],

  ['/source', ['configuration', 'source']],
  ['/profiles', ['configuration', 'profiles']],
  ['/values', ['configuration', 'values']],
  ['/modules', ['configuration', 'modules']],
  ['/files', ['configuration', 'files']],
  // The automation entities live under their own top-level detail routes, so
  // they are mapped back onto the tab they are reached from.
  ['/automation/orchestrations', ['configuration', 'automation', 'orchestrations']],
  ['/automation/schedules', ['configuration', 'automation', 'schedules']],
  ['/automation', ['configuration', 'automation', 'reactors']],
  ['/reactors', ['configuration', 'automation', 'reactors']],

  ['/orchestrations', ['configuration', 'automation', 'orchestrations']],
  ['/schedules', ['configuration', 'automation', 'schedules']],

  ['/access/organisation', ['access', 'organisation']],
  ['/access/users', ['access', 'users']],
  ['/access/audit', ['access', 'audit']],

  ['/settings', ['settings']],
  ['/documentation', ['documentation']],
  ['/account', ['account']],
  ['/legal', ['legal']],
]

export function pageTrail(pathname: string): string[] {
  if (pathname === '/') return ['dashboard']
  const match = TRAILS.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`))
  return match ? match[1] : []
}

// The document title for a route: the page, then the product, so a tab is
// readable when it is narrow.
export function pageTitle(pathname: string): string {
  const trail = pageTrail(pathname)
  return trail.length > 0 ? `${trail[trail.length - 1]} · konfig` : 'konfig'
}
