import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { MapPinOffIcon } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'

export type NotFoundProps = {
  title?: string
  description?: ReactNode
  // The circled glyph above the title. Swap it when the reason is not "this
  // path does not resolve" - a dropped pin is the wrong picture for a feature
  // that exists but is switched off.
  icon?: LucideIcon
  // Replaces the "back to dashboard" button entirely, for callers that can
  // offer something more useful (settings, the parent list).
  action?: ReactNode
}

// Shown for unknown paths. Rendered as the app layout route's notFoundComponent,
// so it appears inside the app shell (sidebar + header).
//
// Everything is overridable because this component is also rendered by pages
// that are not 404s at all: patch management, when the deployment has it turned
// off, reached for the nearest empty state and got "the page you're looking for
// doesn't exist or has moved", a sentence about config objects deleted from git,
// and a link to the dashboard - three statements that are all false for a
// feature that is simply disabled, and no next action. Callers pass their own
// copy; the defaults are still the real 404's.
// The two ignored keys are there because this is also wired straight into
// router.tsx and app/routes.tsx as a notFoundComponent, which TanStack calls
// with `{ isNotFound, routeId, data }`: an all-optional props object that shares
// no property with what the router passes is rejected outright by TS's weak-type
// check. (Spelling the pair out rather than saying `Partial<NotFoundRouteProps>`
// - that type's `routeId` is derived from the route tree, and naming it from a
// module the tree imports makes the tree's own type circular.)
export function NotFound({
  title = 'page not found',
  // A bookmark or shared link to a config object that a merged PR has since
  // deleted lands here, so name that cause too: otherwise the operator assumes
  // they mistyped and goes looking for the wrong fault.
  description = "the page you're looking for doesn't exist or has moved. a link to a config object that has since been removed from the git source lands here too.",
  icon: Icon = MapPinOffIcon,
  action,
}: NotFoundProps & { isNotFound?: boolean; data?: unknown } = {}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 py-24 text-center">
      <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon aria-hidden className="size-5" />
      </div>
      <div className="max-w-sm space-y-1">
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="text-ui text-muted-foreground">{description}</p>
      </div>
      {action ?? (
        <Button asChild variant="outline">
          <Link to="/">back to dashboard</Link>
        </Button>
      )}
    </div>
  )
}
