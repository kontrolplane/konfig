import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { labelClass } from '@/components/typography'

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
  // Whether the number could not be read at all.
  //
  // Optional and false by default so every existing call site keeps its
  // behaviour, but a tile that takes a count needs it: on a failed fetch the
  // query's `data` is undefined, so a page counting `(data ?? []).length`
  // hands this component a perfectly well-formed `0`. A band reading
  // "security updates 0 / not reported 0" is not a statement about anybody's
  // patch level, and it is the one reading a fleet console must never invent -
  // zero of something bad is the shape of good news.
  //
  // The patch page already works around its absence by mapping every value
  // through a local `stat()` helper that swaps in an em dash (see
  // features/patch/views/View.tsx). That gets the sighted reading right and
  // leaves a screen reader hearing a bare dash, which is why the treatment
  // belongs here instead: one tile, one answer, with the word attached.
  error = false,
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
  error?: boolean
  size?: 'default' | 'compact'
}) {
  // pending before error before data, the order §1 of the console standard sets:
  // the two flags are mutually exclusive in TanStack Query v5, and branching the
  // other way would let a stale `isError` from a previous key paint over a
  // first load that is still in flight.
  //
  // `alert` is suppressed in both. It paints the number and the icon
  // destructive to say "this count is bad", and neither a skeleton nor an
  // unreadable value is a count - a red em dash reads as a fleet on fire when
  // the truth is that the console could not ask.
  const unresolved = Boolean(loading) || error
  const flagged = Boolean(alert) && !unresolved

  const inner = (
    // min-w-0: this div (or the Link below it) is the grid item, and a grid item
    // floors at its content width unless told otherwise - so a nine-digit count
    // or a forty-character status pushes the whole band wider than its card and
    // StatBand's overflow-hidden clips whichever cell was last. The truncation
    // inside is what makes the floor safe to remove.
    <div
      aria-busy={loading}
      className={cn(
        'flex h-full min-w-0 flex-col px-5 py-4',
        size === 'default' && 'min-h-28',
        // The surface moves to the Link when there is one (see below), so the
        // link's inset focus ring is painted on top of it instead of under it.
        !to && 'bg-card',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className={cn(labelClass, 'min-w-0 truncate')}>{label}</span>
        {/* Decorative: the label beside it says the same thing in words, and the
            alert hue is already carried by the value. Marked here rather than at
            each call site because half of them pass a bare <Server /> and half
            pass `aria-hidden` themselves - one place is one answer. */}
        <span
          aria-hidden
          className={cn('shrink-0 text-muted-foreground', flagged && 'text-destructive')}
        >
          {icon}
        </span>
      </div>
      {/* data-verbatim: the value is data somebody else owns - a count, a unit
          off the facts ("1.5 GiB"), a hostname - and index.css lowercases by
          [data-slot], so a tile dropped inside a card title or a dialog title
          would quietly recase it. Cheap here, and the alternative is every call
          site remembering. */}
      <div
        data-verbatim
        className={cn(
          'mt-2.5 min-w-0 truncate font-semibold tabular-nums',
          size === 'default' ? 'text-2xl' : 'text-xl',
          flagged && 'text-destructive',
        )}
      >
        {loading ? (
          // Sized to the text it stands in for rather than to one fixed height:
          // a skeleton a few pixels off the real line box is a band that jumps
          // when the poll lands, and on a page of links that is a click landing
          // somewhere else. text-2xl and text-xl are 2rem and 1.75rem of line
          // box, so h-8 and h-7, with no margin of their own. It was h-7 for
          // both, which left the headline band 4px short.
          //
          // ui/skeleton already carries aria-hidden, so the grey bar is not read
          // out; the announcement belongs once per loading surface, and the
          // surface here is the band, not the cell. aria-busy above is this
          // cell's half of that.
          <Skeleton className={size === 'default' ? 'h-8 w-16' : 'h-7 w-12'} />
        ) : error ? (
          // An em dash, muted, at the headline size: the band keeps its rhythm,
          // and the dash is the console's existing word for "not told" (the
          // patch table's unreported cells, relativeTime's unknown). The word
          // rides along for assistive technology because the dash alone is
          // indistinguishable from a legitimately absent value read aloud, and
          // because §2 does not let a rendering of "we do not know" be carried
          // by a glyph and a colour.
          //
          // Not `0`, and not the word at full size: a zero is a claim, and
          // "unavailable" set in 2xl turns a four-tile band into a paragraph.
          <span className="font-normal text-muted-foreground">
            &mdash;<span className="sr-only"> unavailable</span>
          </span>
        ) : (
          value
        )}
      </div>
      {/* tabular-nums here too: the sub line counts things ("8 waiting in
          total", "12 of 40 reporting a commit") and these pages poll every
          5-10s, so proportional digits shift the sentence under the reader. */}
      {sub && <p className="mt-1 min-w-0 text-ui text-muted-foreground tabular-nums">{sub}</p>}
    </div>
  )
  // focus-ring-inset because the tile is a borderless link filling a cell of
  // StatBand's hairline grid, inside a card that is overflow-hidden: it had only
  // the browser's default outline, which the card clipped on the outer tiles.
  // The inset ring is the one a row link uses for the same edge-to-edge shape.
  //
  // The tile's surface lives here rather than on the div inside: an inset
  // box-shadow is painted with its own element's background, beneath that
  // element's children, so with bg-card on the child the ring was drawn and
  // then covered. focus-visible:bg-muted/40 mirrors the hover, so a keyboard
  // operator gets the same "this tile goes somewhere" cue as a pointer.
  return to ? (
    <Link
      to={to}
      search={search}
      className="focus-ring-inset block h-full min-w-0 bg-card transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
    >
      {inner}
    </Link>
  ) : (
    inner
  )
}
