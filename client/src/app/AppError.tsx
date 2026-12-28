import { Link, useRouter } from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { CopyIcon, TriangleAlertIcon } from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { Button } from '@/components/ui/button'

// The console's error boundary, wired as the router's `defaultErrorComponent`
// so every route match gets one.
//
// Until this existed there was no error boundary anywhere in the app. TanStack
// v1 only wraps a match in a CatchBoundary when that match actually has an
// `errorComponent`, and nothing did, so a render error in any page threw past
// the router and React unmounted the whole tree: one row of data in a shape a
// page did not expect took the sidebar, the header and every way out with it,
// and left a white page. Because the default applies per match, the boundary
// that catches a page sits inside the Layout's Outlet, so the shell survives.
//
// This is deliberately not the same reading as DetailError/ListError. Those say
// the request to the controlplane failed, which is a statement about the
// controlplane and is usually true. This one is a statement about the console:
// the data arrived and the page could not render it. That is our bug, and
// sending an operator to go and look at their controlplane for it would send
// them to the wrong place - the same mistake, one level up, that ListError
// exists to stop a list making about an empty repo.
//
// No logging here: React 19 already reports an error caught by a boundary
// through its own console.error, and the router warns which match it came from.
export function AppError({ error, reset }: ErrorComponentProps) {
  const router = useRouter()
  // The router types a caught error as unknown: anything can be thrown.
  const message =
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
      ? error.message
      : undefined

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 py-24 text-center">
      <div className="flex size-10 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        <TriangleAlertIcon aria-hidden className="size-5" />
      </div>
      <div className="max-w-sm space-y-2">
        <h1 className="text-xl font-semibold">this page could not be displayed</h1>
        <p className="text-ui text-muted-foreground">
          the console hit an error while rendering this page. the rest of the console still works,
          so the navigation and every other page are unaffected.
        </p>
        {/* The message verbatim, because it is the only thing an operator can
            carry into a bug report, and because it is not ours to restyle: a
            TypeError's text and an api error string are both data the console
            was handed. break-words because a stack-shaped message has no
            spaces to wrap at. */}
        {message && (
          <p data-verbatim className="text-ui break-words text-muted-foreground">
            <code>{message}</code>
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button
          variant="outline"
          onClick={() => {
            // invalidate re-runs the route's loaders and bumps the key the
            // boundary resets on, which is the documented recovery for an
            // error thrown while loading. reset() covers the other half: a
            // plain render error has no loader to re-run, so there would be
            // nothing for invalidate to change and the boundary would stay up.
            void router.invalidate()
            reset()
          }}
        >
          try again
        </Button>
        <Button asChild variant="ghost">
          <Link to="/">back to dashboard</Link>
        </Button>
        {/* The message is the bug report, and selecting a long unbroken
            TypeError out of a centred paragraph on a phone is its own small
            ordeal. copyToClipboard toasts both outcomes, so a refused write in
            a non-secure context is not reported as a copy. */}
        {message && (
          <Button variant="ghost" onClick={() => void copyToClipboard(message, 'error copied')}>
            <CopyIcon aria-hidden />
            copy error
          </Button>
        )}
      </div>
    </div>
  )
}
