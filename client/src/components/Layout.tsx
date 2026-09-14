import type { CSSProperties } from 'react'
import { Outlet } from '@tanstack/react-router'
import { AppSidebar } from '@/components/app-sidebar'
import { SiteHeader } from '@/components/site-header'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'

export function Layout() {
  return (
    <SidebarProvider
      style={
        {
          '--sidebar-width': 'calc(var(--spacing) * 72)',
          '--header-height': 'calc(var(--spacing) * 12)',
        } as CSSProperties
      }
    >
      <AppSidebar variant="inset" />
      <SidebarInset>
        <SiteHeader />
        {/* No max-width cap: this is a fleet console, and its centre of gravity is
            wide tables - packages, events, audit, run history - that read better
            using the whole inset than centred in a 72rem column. Every surface
            that genuinely needs a reading measure sets its own and does not rely
            on the shell for it: PageHeader descriptions and FlowPanel cap at
            max-w-3xl, the documentation and legal prose at max-w-2xl. A rem cap
            here would also shrink with the 90% root font-size, which is meant to
            tighten type and spacing density, not narrow the layout. */}
        <div className="mx-auto flex w-full flex-1 flex-col gap-4 p-6 md:p-8">
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}
