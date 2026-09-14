import { EyeOff } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// The categories the controlplane emits (its emitEvent call sites, plus the
// beacons in cmd/agent). Fixed rather than
// derived from what has arrived, so the filter does not shift under the cursor
// as events come in.
export const CATEGORIES = [
  'agent',
  'state',
  'job',
  'beacon',
  'config',
  'schedule',
  'orchestration',
  'reactor',
] as const

// Category filter: a converge fleet-wide floods the tail with state.result, so
// narrowing to beacons or job returns is what makes the page readable during
// real activity.
export function EventFilters({
  category,
  onCategory,
  counts,
  total,
  unchanged,
  hideUnchanged,
  onHideUnchanged,
}: {
  category: string
  onCategory: (category: string) => void
  // Per-category counts over the rows the page would show, not over the raw
  // tail: a badge reading 40 next to a table showing 3 rows is worse than no
  // count at all.
  counts: Record<string, number>
  total: number
  unchanged: number
  hideUnchanged: boolean
  onHideUnchanged: (hide: boolean) => void
}) {
  return (
    <div
      role="group"
      aria-label="narrow the tail"
      className="mb-3 flex flex-wrap items-center gap-1.5"
    >
      {(['all', ...CATEGORIES] as const).map((value) => {
        const count = value === 'all' ? total : (counts[value] ?? 0)
        return (
          <Button
            key={value}
            variant={category === value ? 'secondary' : 'ghost'}
            size="sm"
            className="gap-1.5"
            aria-pressed={category === value}
            onClick={() => onCategory(value)}
          >
            {value}
            <span className="tabular-nums text-muted-foreground">{count}</span>
          </Button>
        )
      })}

      {/* Only offered once there is something to hide, so the control does not
          sit there inert on a quiet page. */}
      {unchanged > 0 && (
        // Through the console's tooltip rather than a native `title`, for the
        // reason the header's controls already give: `title` is keyboard
        // unreachable and it ignores the disable-tooltips preference every
        // other hint in the app honours. This control was the one hint on the
        // page still using it.
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant={hideUnchanged ? 'secondary' : 'ghost'}
              size="sm"
              className="ml-auto gap-1.5"
              aria-pressed={hideUnchanged}
              onClick={() => onHideUnchanged(!hideUnchanged)}
            >
              <EyeOff aria-hidden className="size-3.5" />
              hide unchanged
              <span className="tabular-nums text-muted-foreground">{unchanged}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {hideUnchanged
              ? 'show the converges that changed nothing'
              : 'hide the converges that changed nothing and failed nothing'}
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
