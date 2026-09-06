import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

// A band of connected stat cells: one card, a hairline grid, no cell borders of
// their own.
//
// It lived in the dashboard, which is where the shape was invented, and the
// patch page needed the same one - so it moved here beside the cell it is a band
// of. Two copies of a five-line layout is how two pages that should read as one
// system stop doing so.
export function StatBand({ cols, children }: { cols: string; children: ReactNode }) {
  return (
    <Card className="overflow-hidden p-0">
      <div className={cn('grid gap-px bg-border', cols)}>{children}</div>
    </Card>
  )
}

// One metric in a stat band: label, value, and a muted icon. Cells sit inside a
// connected card's hairline grid (gap-px over bg-border), so the cell owns no
// border of its own. `size` picks the headline band (2xl) or the compact detail
// row (xl); the two share every other dimension so sibling bands read as kin.
export function Stat({
  label,
  value,
  icon,
  sub,
  to,
  // The filter a tile's own number describes. A tile that counts twelve failed
  // agents and links to an unfiltered list of a thousand makes the reader do
  // the filtering again by hand.
  search,
  alert,
  loading,
  size = 'default',
}: {
  label: string
  value: ReactNode
  icon: ReactNode
  sub?: ReactNode
  to?: string
  search?: Record<string, string | string[]>
  alert?: boolean
  loading?: boolean
  size?: 'default' | 'compact'
}) {
  const inner = (
    <div
      className={cn(
        'flex h-full flex-col bg-card px-5 py-4',
        size === 'default' && 'min-h-28',
        to && 'transition-colors hover:bg-muted/40',
      )}
    >
      <div className="flex items-center justify-between">
        <span className="text-2xs font-medium uppercase tracking-wider text-muted-foreground">
          {label}
        </span>
        <span className={cn('text-muted-foreground', alert && 'text-destructive')}>{icon}</span>
      </div>
      <div
        className={cn(
          'mt-2.5 font-semibold tabular-nums',
          size === 'default' ? 'text-2xl' : 'text-xl',
          alert && 'text-destructive',
        )}
      >
        {loading ? <Skeleton className="h-7 w-12" /> : value}
      </div>
      {sub && <p className="mt-1 text-xs text-muted-foreground">{sub}</p>}
    </div>
  )
  return to ? (
    <Link to={to} search={search} className="block h-full">
      {inner}
    </Link>
  ) : (
    inner
  )
}
