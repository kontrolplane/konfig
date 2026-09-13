import { Fragment, useEffect } from 'react'
import { Link, useLocation } from '@tanstack/react-router'
import { pageTitle, pageTrail } from '@/lib/navigation'
import { Kbd } from '@/components/ui/kbd'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'

// Whether to spell the sidebar shortcut the way this keyboard does. The
// primitive listens for meta *or* ctrl, so both are true; only the hint has to
// pick one, and offering an operator on Linux a ⌘ they do not have is worse
// than offering no hint at all.
const APPLE = typeof navigator !== 'undefined' && /Mac|iP(hone|ad|od)/.test(navigator.userAgent)

// The tab and history entry track the route too, not just the page's heading.
// A segment pointing at the route already open is the current page rather than
// somewhere to go, so only the ones that lead elsewhere become links - which on
// a detail route includes the last segment. Where each one leads comes from
// lib/navigation with the trail itself: this file used to keep its own copy of
// that table, and the copy was three sections out of date.
export function SiteHeader() {
  const { pathname } = useLocation()
  const trail = pageTrail(pathname)

  useEffect(() => {
    document.title = pageTitle(pathname)
  }, [pathname])

  return (
    // sticky, because the console's centre of gravity is long tables and the
    // page scrolls at the document level: scrolling an events or packages list
    // used to carry the breadcrumb and the sidebar trigger away above the fold,
    // which on a collapsed sidebar took the only visible way back into the
    // navigation with them.
    <header className="sticky top-0 z-20 flex h-(--header-height) shrink-0 items-center gap-2 border-b bg-background transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)">
      <div className="flex w-full items-center gap-1 px-4 lg:gap-2 lg:px-6">
        {/* The shortcut was discoverable only by reading the source: the
            trigger's only affordance is an sr-only name. */}
        <Tooltip>
          <TooltipTrigger asChild>
            <SidebarTrigger className="-ml-1" />
          </TooltipTrigger>
          <TooltipContent side="bottom">
            toggle sidebar <Kbd>{APPLE ? '⌘B' : 'Ctrl B'}</Kbd>
          </TooltipContent>
        </Tooltip>
        <Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-4" />
        <Breadcrumb>
          <BreadcrumbList className="text-base">
            {trail.map(([label, to], i) => {
              const isLast = i === trail.length - 1
              const isCurrent = to !== undefined && to === pathname
              return (
                <Fragment key={label}>
                  <BreadcrumbItem>
                    {to !== undefined && !isCurrent ? (
                      <BreadcrumbLink
                        asChild
                        className="focus-ring rounded-sm underline-offset-4 hover:underline"
                      >
                        <Link to={to}>{label}</Link>
                      </BreadcrumbLink>
                    ) : isLast ? (
                      <BreadcrumbPage className="font-medium">{label}</BreadcrumbPage>
                    ) : (
                      label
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
