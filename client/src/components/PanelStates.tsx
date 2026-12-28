import type { ComponentType } from 'react'
import { RefreshCw } from 'lucide-react'
import { EmptyState } from '@/components/List'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

// The pending and failed readings of one aside panel on a detail page - a
// profile's "applies to", a module's "used by", an orchestration's schedules
// or run history - which reads a query the page itself does not depend on.
//
// One component for every detail page because the panels had grown two
// different failed readings: the config pages drew an error-toned icon, title
// and hint with no way to ask again, and the automation pages drew a sentence
// with a retry button. The same outage looked different depending on which
// page an operator was standing on, and only half of them could recover
// without a full reload.

// The placeholder a panel shows while its query is on its way, in the shape of
// the card that replaces it so the column does not redraw when the data lands.
//
// One role="status" for the surface and aria-hidden on the bars themselves: a
// screen reader reading out six grey rectangles is what happens when each call
// site decides for itself.
//
// my-0.5 on a h-4 bar is the row's own height, not decoration: the rows this
// stands in for are text-sm (a 20px line) inside py-2.5, and a bare h-4 bar
// left each placeholder row 4px short - a twelve-pixel jump on a three-row
// panel when the data arrived.
export function PanelSkeleton({ label, rows = 2 }: { label: string; rows?: number }) {
  return (
    <div aria-busy>
      <p role="status" className="sr-only">
        loading {label}
      </p>
      <Card aria-hidden className="gap-0 divide-y divide-border p-0">
        {/* Keyed by index: fixed-length placeholder rows that never reorder,
            which is the one case §9 sanctions it for (ListLoading does the
            same). */}
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="px-4 py-2.5">
            <Skeleton className={i % 2 === 0 ? 'my-0.5 h-4 w-2/3' : 'my-0.5 h-4 w-1/2'} />
          </div>
        ))}
      </Card>
    </div>
  )
}

// The failed reading: the shared EmptyState in its error tone, on a card the
// height of a short list, so it cannot be mistaken for the panel's genuinely
// empty reading (a DetailEmpty, which is a quiet one-line card).
//
// Not DetailError, which is the page-level card (py-16, its own back link)
// that replaces a whole detail page; this is one panel of several in a narrow
// aside, and the page around it loaded fine.
//
// `onRetry` refetches only the read that failed: nothing was mutated, so there
// is nothing to invalidate, and the queries that did answer must not be thrown
// away to retry the one that did not. `retrying` should be the query's
// isFetching, so a second click cannot queue a second request behind the
// first. Not a live region: the page above already made its one announcement,
// and the button's disabled + aria-busy state says a retry is in flight.
export function PanelError({
  icon,
  title,
  hint,
  onRetry,
  retrying = false,
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  hint: string
  onRetry?: () => unknown
  retrying?: boolean
}) {
  return (
    <Card className="items-center gap-4 py-8">
      <EmptyState icon={icon} tone="error" title={title} hint={hint} />
      {onRetry && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => void onRetry()}
          disabled={retrying}
          aria-busy={retrying}
        >
          <RefreshCw aria-hidden className={cn(retrying && 'animate-spin')} />
          retry
        </Button>
      )}
    </Card>
  )
}
