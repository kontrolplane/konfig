import { useEffect } from 'react'
import { Link, useLocation } from '@tanstack/react-router'
import { MapPinOffIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

// Shown for unknown paths. Rendered as the app layout route's notFoundComponent,
// so it appears inside the app shell (sidebar + header).
export function NotFound() {
  const { pathname } = useLocation()

  // lib/navigation has no trail for a path nothing serves, so SiteHeader falls
  // back to a bare "konfig" - a tab that reads exactly like the dashboard's
  // neighbour. Set after it, not instead of it: SiteHeader comes first in the
  // tree, so its effect runs first and this one has the last word, and keyed on
  // the path so a second wrong address does not lose the title to the first.
  useEffect(() => {
    document.title = 'page not found · konfig'
  }, [pathname])

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 py-24 text-center">
      <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <MapPinOffIcon aria-hidden className="size-5" />
      </div>
      <div className="max-w-sm space-y-2">
        <h1 className="text-xl font-semibold">page not found</h1>
        {/* The path echoed back, because "page not found" on its own does not
            say which reading it is: an operator cannot tell a typo from a
            console that lost a route, and the one thing that separates them is
            the string they actually asked for.

            data-verbatim because this is the visitor's string, not ours. `code`
            happens to be exempt from the lowercasing in index.css already, but
            the attribute is what makes that deliberate rather than a side
            effect of the tag - /Agents must not render as /agents on a page
            whose whole job is to say what was requested. break-all because a
            mistyped templated path is a long run with nothing to wrap at. */}
        <p className="text-ui text-muted-foreground">
          nothing is served at{' '}
          <code data-verbatim className="break-all">
            {pathname}
          </code>
          .
        </p>
        {/* A bookmark or shared link to a config object that a merged PR has
            since deleted lands here, so name that cause too: otherwise the
            operator assumes they mistyped and goes looking for the wrong fault. */}
        <p className="text-ui text-muted-foreground">
          the page you're looking for doesn't exist or has moved. a link to a config object that has
          since been removed from the git source lands here too.
        </p>
      </div>
      <Button asChild variant="outline">
        <Link to="/">back to dashboard</Link>
      </Button>
    </div>
  )
}
