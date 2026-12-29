import type { CSSProperties } from 'react'
import { Outlet, useRouterState } from '@tanstack/react-router'
import { AppSidebar } from '@/components/app-sidebar'
import { SiteHeader } from '@/components/site-header'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'

// Where the content area starts, for the skip link below. A string constant
// rather than two literals because the link and its target agreeing is the
// whole feature.
const CONTENT_ID = 'console-content'

export function Layout() {
  // Every page in this console is a lazy chunk, and §8 rules out a
  // pendingComponent (it would throw away a page whose own in-page skeleton is
  // the better answer). What that leaves is not a blank content area - the
  // router keeps the page you are leaving mounted until the next route's chunk
  // has loaded - it leaves a click that appears to have done nothing, for as
  // long as the chunk takes on a cold cache or a hotel wifi. So the shell owes
  // the operator an acknowledgement, and only that: a hairline at the top edge
  // of the inset, positioned absolutely so it cannot move a single row of the
  // table underneath it, plus aria-busy and one role="status" so the same fact
  // reaches a screen reader. No animation - index.css deliberately slows motion
  // and a bar that simply appears already says "working".
  //
  // `isLoading` and not `status === 'pending'`: the router only returns status
  // to 'idle' from an effect in its Transitioner, so status is 'pending' on
  // every first render (and forever under renderToStaticMarkup, which is how
  // Layout.test.tsx caught it). isLoading is set true and false inside load()
  // itself, so it covers exactly the window that matters - beforeLoad, the
  // loaders, and the lazy chunk - and nothing else.
  const navigating = useRouterState({ select: (state) => state.isLoading })

  return (
    <SidebarProvider
      style={
        {
          '--sidebar-width': 'calc(var(--spacing) * 72)',
          '--header-height': 'calc(var(--spacing) * 12)',
        } as CSSProperties
      }
    >
      {/* First focusable thing in the app, because the console's nav is 17
          entries plus a logo and an account menu, and without this a keyboard or
          screen-reader user tabbed through all of them again on every
          navigation. Deliberately not sr-only/not-sr-only: `not-sr-only` sets
          position:static, so a focused skip link would join the provider's flex
          row and shove the sidebar sideways. Translating it out of view instead
          keeps it out of flow in both states, and `fixed` rather than
          `absolute` so it lands in the viewport rather than at the top of a
          document the operator has already scrolled down. */}
      <a
        href={`#${CONTENT_ID}`}
        className="focus-ring fixed left-4 top-4 z-50 -translate-y-24 rounded-md border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md transition-transform focus:translate-y-0 motion-reduce:transition-none"
      >
        skip to content
      </a>
      <AppSidebar variant="inset" />
      {/* min-w-0: SidebarInset is the <main>, and it is a flex item of the
          provider's row. Without this its automatic minimum size is its content
          width, so one un-scrollable wide child - a table someone forgot to wrap
          - widens the inset past the viewport and scrolls the *document*
          sideways, taking the header's controls off screen with it. With it the
          offender overflows alone and the shell holds its shape. (The wide
          surfaces themselves are already right: ui/table wraps every table in
          its own overflow-x-auto container, which is what keeps the agent
          packages table inside the inset.) */}
      <SidebarInset className="min-w-0">
        {navigating && (
          <>
            <div
              aria-hidden
              // md:rounded-t-xl because that is where SidebarInset's own
              // rounding kicks in, so the bar follows the corner instead of
              // squaring it off.
              className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 bg-primary/70 md:rounded-t-xl"
            />
            <span role="status" className="sr-only">
              loading the next page
            </span>
          </>
        )}
        <SiteHeader />
        {/* No max-width cap: this is a fleet console, and its centre of gravity is
            wide tables - packages, events, audit, run history - that read better
            using the whole inset than centred in a 72rem column. Every surface
            that genuinely needs a reading measure sets its own and does not rely
            on the shell for it: PageHeader descriptions and FlowPanel cap at
            max-w-3xl, the documentation and legal prose at max-w-2xl. A rem cap
            here would also shrink with the 90% root font-size, which is meant to
            tighten type and spacing density, not narrow the layout.
            p-6 at every width below md, on purpose. Stepping it down to p-4 on
            a phone bought 16px of width but moved the content's left edge in
            from under the header's sidebar trigger and breadcrumb, which stay
            on their own inset - so every page's title sat visibly left of the
            row above it. Alignment with the header is the one that is seen on
            every page; the narrow-screen width is better won inside the
            components that need it (tables already scroll in their card). */}
        <div
          id={CONTENT_ID}
          // The skip link's target has to be focusable for the browser to move
          // focus here rather than only scrolling; -1 keeps it out of the tab
          // order it exists to shorten.
          tabIndex={-1}
          aria-busy={navigating}
          className="mx-auto flex w-full min-w-0 flex-1 flex-col gap-4 p-6 md:p-8"
        >
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}
