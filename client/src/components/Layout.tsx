import { useEffect, useRef, type CSSProperties } from 'react'
import { Outlet, useLocation } from '@tanstack/react-router'
import { AppSidebar } from '@/components/app-sidebar'
import { SiteHeader } from '@/components/site-header'
import { SidebarInset, SidebarProvider, useSidebar } from '@/components/ui/sidebar'

// On mobile the sidebar is a Sheet, and a Sheet only closes when something
// tells it to. Nothing did: tapping "agents" routed *underneath* a drawer that
// stayed open on top of the page, so the operator had to find and tap the
// overlay to see where they had just gone.
//
// Closing it centrally rather than on each Link is what keeps it closed for
// every way out of the drawer - the nav items, the logo, the account menu - and
// for the ones that are not links at all, like a redirect out of a page whose
// object has been deleted. Mounting is not navigation, so the first run is a
// no-op: openMobile starts closed.
function CloseDrawerOnNavigate() {
  const { pathname } = useLocation()
  const { setOpenMobile } = useSidebar()

  useEffect(() => {
    setOpenMobile(false)
  }, [pathname, setOpenMobile])

  return null
}

// Which state the sidebar was left in, read back out of the cookie the sidebar
// primitive has always written. Upstream shadcn reads it in a Next.js server
// component and hands it down as defaultOpen; there is no server here, so the
// read happens on the client instead. Without it the write was pure cookie
// traffic and an operator who collapsed the sidebar got it back on every
// reload. Absent (or unparseable) means open, which is the shape the console
// is designed around.
function sidebarDefaultOpen(): boolean {
  if (typeof document === 'undefined') return true
  const match = document.cookie.match(/(?:^|;\s*)sidebar_state=([^;]*)/)
  return match ? match[1] !== 'false' : true
}

export function Layout() {
  const { pathname } = useLocation()
  const main = useRef<HTMLElement>(null)
  const mounted = useRef(false)

  // A route change replaces everything below the header and moves nothing:
  // focus stayed on the sidebar link that was activated, so a keyboard or
  // screen-reader user got no indication the page had changed and had to tab
  // back down through the rest of the nav to reach it. Focusing the main
  // landmark announces the new page's heading and puts the next Tab inside the
  // content. Skipped on the first render, where there is no navigation to
  // report and stealing focus would only scroll the page.
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true
      return
    }
    main.current?.focus()
  }, [pathname])

  return (
    <SidebarProvider
      defaultOpen={sidebarDefaultOpen()}
      style={
        {
          '--sidebar-width': 'calc(var(--spacing) * 72)',
          '--header-height': 'calc(var(--spacing) * 12)',
        } as CSSProperties
      }
    >
      <CloseDrawerOnNavigate />
      {/* The first tab stop on every page, because without it the first tab
          stops were the logo, seventeen nav links and the account menu - on
          every route, and again after every navigation. Visible only while it
          holds focus. */}
      <a
        href="#main-content"
        className="focus-ring sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-popover focus:px-3 focus:py-2 focus:text-sm focus:shadow-md"
      >
        skip to content
      </a>
      <AppSidebar variant="inset" />
      <SidebarInset>
        <SiteHeader />
        {/* This is the main landmark, not SidebarInset. SidebarInset used to be
            the <main> element, which put the banner and the breadcrumb nav
            inside the content region and left the console with no banner
            landmark at all (a <header> descending from <main> maps to generic),
            while the page itself was an unlabelled <div>. */}
        {/* No max-width cap: this is a fleet console, and its centre of gravity is
            wide tables - packages, events, audit, run history - that read better
            using the whole inset than centred in a 72rem column. Every surface
            that genuinely needs a reading measure sets its own and does not rely
            on the shell for it: PageHeader descriptions and FlowPanel cap at
            max-w-3xl, the documentation and legal prose at max-w-2xl. A rem cap
            here would also shrink with the 90% root font-size, which is meant to
            tighten type and spacing density, not narrow the layout. */}
        <main
          id="main-content"
          ref={main}
          tabIndex={-1}
          className="flex w-full flex-1 flex-col gap-4 p-6 outline-none md:p-8"
        >
          <Outlet />
        </main>
      </SidebarInset>
    </SidebarProvider>
  )
}
