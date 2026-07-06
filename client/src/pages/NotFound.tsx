import { Link } from '@tanstack/react-router'
import { MapPinOffIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

// Shown for unknown paths. Rendered as the root route's notFoundComponent, so
// it appears inside the app shell (sidebar + header).
export function NotFound() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 py-24 text-center">
      <MapPinOffIcon className="size-8 text-muted-foreground" />
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">page not found</h1>
        <p className="text-[13px] text-muted-foreground">
          the page you're looking for doesn't exist or has moved.
        </p>
      </div>
      <Button asChild variant="outline">
        <Link to="/">back to dashboard</Link>
      </Button>
    </div>
  )
}
