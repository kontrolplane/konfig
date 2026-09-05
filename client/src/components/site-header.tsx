import { Fragment, useEffect } from 'react'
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

export function SiteHeader() {
  const { pathname } = useLocation()
  const segments = pageTrail(pathname)

  // The tab and history entry track the route too, not just the page's heading.
  useEffect(() => {
    document.title = pageTitle(pathname)
  }, [pathname])

  return (
    <header className="flex h-(--header-height) shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)">
      <div className="flex w-full items-center gap-1 px-4 lg:gap-2 lg:px-6">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-4" />
        <Breadcrumb>
          <BreadcrumbList className="text-base">
            {segments.map((segment, i) => {
              const isLast = i === segments.length - 1
              const to = SEGMENT_ROUTES[segment]
              // A segment pointing at the route we are already on is the current
              // page, not somewhere to go, so only the ones that lead elsewhere
              // become links, which on a detail route includes the last segment.
              const isCurrent = to !== undefined && to === pathname
              return (
                <Fragment key={segment}>
                  <BreadcrumbItem>
                    {to !== undefined && !isCurrent ? (
                      <BreadcrumbLink
                        asChild
                        className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <Link to={to}>{segment}</Link>
                      </BreadcrumbLink>
                    ) : isLast ? (
                      <BreadcrumbPage className="font-medium">{segment}</BreadcrumbPage>
                    ) : (
                      segment
                    )}
                  </BreadcrumbItem>
                  {!isLast && <BreadcrumbSeparator />}
                </Fragment>
              )
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
    </header>
  )
}
