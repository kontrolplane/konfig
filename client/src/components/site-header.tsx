import { Fragment } from 'react'
import { useLocation } from '@tanstack/react-router'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'

// Breadcrumb segments for the current route. The "fleet" group items are shown
// as a path; standalone pages just use their own name.
function segmentsForPath(pathname: string): string[] {
  if (pathname === '/') return ['dashboard']
  if (pathname.startsWith('/agents')) return ['fleet', 'agents']
  if (pathname.startsWith('/settings')) return ['settings']
  return []
}

export function SiteHeader() {
  const { pathname } = useLocation()
  const segments = segmentsForPath(pathname)

  return (
    <header className="flex h-(--header-height) shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)">
      <div className="flex w-full items-center gap-1 px-4 lg:gap-2 lg:px-6">
        <SidebarTrigger className="-ml-1" />
        <Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-4" />
        <Breadcrumb>
          <BreadcrumbList className="text-base">
            {segments.map((segment, i) => {
              const isLast = i === segments.length - 1
              return (
                <Fragment key={segment}>
                  <BreadcrumbItem>
                    {isLast ? (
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
