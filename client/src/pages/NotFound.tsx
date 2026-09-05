import { Link } from '@tanstack/react-router'
import { MapPinOffIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

// Shown for unknown paths. Rendered as the app layout route's notFoundComponent,
// so it appears inside the app shell (sidebar + header).
export function NotFound() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 py-24 text-center">
      <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <MapPinOffIcon aria-hidden className="size-5" />
      </div>
      <div className="max-w-sm space-y-1">
        <h1 className="text-xl font-semibold">page not found</h1>
        {/* A bookmark or shared link to a config object that a merged PR has
            since deleted lands here, so name that cause too: otherwise the
            operator assumes they mistyped and goes looking for the wrong fault. */}
        <p className="text-[13px] text-muted-foreground">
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
