import { Fragment, memo, useEffect } from 'react'
import { Link, useLocation, type LinkProps } from '@tanstack/react-router'
import { pageTitle, pageTrail } from '@/lib/navigation'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'

// Where each trail label leads. Detail routes carry their section's trail rather
// than the entity (see lib/navigation), so an operator who drilled into one
// agent from an event gets back to the fleet list from the header instead of
// hunting for the sidebar entry they came in through.
//
// Grouping labels ('fleet', 'configuration', 'access') head a sidebar group,
// not a route, and are deliberately absent here so they render as plain text
// instead of a link that goes nowhere. 'reactors' is the automation route's own
// index tab, which is why it shares '/automation'.
const SEGMENT_ROUTES: Record<string, LinkProps['to']> = {
  dashboard: '/',
  agents: '/agents',
  events: '/events',
  source: '/source',
  profiles: '/profiles',
  values: '/values',
  modules: '/modules',
  files: '/files',
  automation: '/automation',
  reactors: '/automation',
  orchestrations: '/automation/orchestrations',
  schedules: '/automation/schedules',
  runs: '/orchestration-runs',
  organisation: '/access/organisation',
  users: '/access/users',
  settings: '/settings',
  documentation: '/documentation',
  account: '/account',
  legal: '/legal',
}

// `isCurrent` above is the only thing that may mark a crumb as the current
// page, and the router's own matching would have overruled it: `<Link>` adds
// aria-current="page" whenever its target is active, and active is prefix-based,
// so on /agents/a-1 the "agents" crumb - a link to the list the operator has
// left - announced itself as the current page. Exact matching leaves
// BreadcrumbPage as the one node that can carry it, which is the whole point of
// deciding this from the pathname rather than from a link's opinion.
const EXACT_MATCH = { exact: true } as const

// The pathname alone, for the same reason as app-sidebar: the trail and the
// title are functions of the path, and subscribing to the whole location
// re-rendered the header on every search-param write a filter box makes.
const selectPathname = (location: { pathname: string }) => location.pathname

// The tab and history entry track the route too, not just the page's heading.
// A segment pointing at the route already open is the current page rather than
// somewhere to go, so only the ones that lead elsewhere become links - which on
// a detail route includes the last segment.
//
// Memoised so Layout's loading-hairline re-renders (two per navigation) skip
// it; the pathname subscription is what re-renders it when it matters.
export const SiteHeader = memo(function SiteHeader() {
  const pathname = useLocation({ select: selectPathname })
  const segments = pageTrail(pathname)

  useEffect(() => {
    document.title = pageTitle(pathname)
  }, [pathname])

  return (
    <header className="flex h-(--header-height) shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)">
      <div className="flex w-full min-w-0 items-center gap-1 px-4 lg:gap-2 lg:px-6">
        {/* aria-expanded comes from SidebarTrigger itself, so the trigger
            already announces whether the sidebar is open. */}
        <SidebarTrigger className="-ml-1" />
        <Separator
          orientation="vertical"
          className="mx-2 shrink-0 data-[orientation=vertical]:h-4"
        />
        {/* The header is a fixed --header-height row, so a trail that wraps does
            not make it taller - it overflows it. `configuration › automation ›
            orchestrations` is the longest one the console can produce and it does
            not fit a 375px phone, so the trail is held on one line and allowed
            to ellipsise instead.
            Which part gives way is the decision: the leading segments shrink and
            the last one does not, so at the narrowest widths an operator keeps
            the page they are on legible and loses the middle of the path. The
            alternative - hiding the leading crumbs below sm: - reads the same to
            the eye but takes them out of the accessibility tree too, and on a
            phone the trail is the only place the section is named at all. */}
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="min-w-0 flex-nowrap text-base">
            {segments.map((segment, i) => {
              const isLast = i === segments.length - 1
              const to = SEGMENT_ROUTES[segment]
              const isCurrent = to !== undefined && to === pathname
              return (
                <Fragment key={segment}>
                  <BreadcrumbItem className={isLast ? 'shrink-0' : 'min-w-0'}>
                    {to !== undefined && !isCurrent ? (
                      <BreadcrumbLink
                        asChild
                        className="focus-ring rounded-sm underline-offset-4 hover:underline"
                      >
                        <Link to={to} activeOptions={EXACT_MATCH} className="truncate">
                          {segment}
                        </Link>
                      </BreadcrumbLink>
                    ) : isLast ? (
                      <BreadcrumbPage className="truncate font-medium">{segment}</BreadcrumbPage>
                    ) : (
                      // A grouping label ('fleet', 'configuration', 'access')
                      // heads a sidebar group rather than a route, so it is text
                      // - but it still needs a box of its own to truncate in.
                      <span className="truncate">{segment}</span>
                    )}
                  </BreadcrumbItem>
                  {!isLast && <BreadcrumbSeparator className="shrink-0" />}
                </Fragment>
              )
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
    </header>
  )
})
