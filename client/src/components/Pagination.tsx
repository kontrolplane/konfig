import { memo, useEffect } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

// Pagination renders a compact prev/next pager with a result range. Pages are
// 0-indexed; it renders nothing when everything fits on one page.

// Thousands grouped in the range line. "showing 1001 to 1025 of 12840" is a
// count an operator has to parse digit by digit, on the line whose only job is
// saying how much there is. Built once: a formatter per render resolves locale
// data every time.
let countFormat: Intl.NumberFormat | undefined
function formatCount(n: number) {
  countFormat ??= new Intl.NumberFormat()
  return countFormat.format(n)
}

// Past this many pages the pager grows first/last controls. Three pages are two
// clicks end to end and the extra pair would be chrome; an audit log or a long
// task history is dozens, and walking back to the newest page one click at a
// time is the thing an operator gives up on.
const JUMP_PAGES = 3

// memo because it sits under a polling table and every caller passes
// primitives plus a state setter (stable), so a poll that changes rows but not
// the page or the total no longer re-renders the pager and its two buttons.
export const Pagination = memo(function Pagination({
  page,
  limit,
  total,
  onPageChange,
  busy = false,
  className,
}: {
  page: number
  limit: number
  total: number
  onPageChange: (page: number) => void
  // True while the page being shown is stale - a query keyed on this page index
  // that is refetching behind `placeholderData`. It marks the range rather than
  // changing the layout, because the distinction an operator needs is "page 2
  // is loading" against "page 2 is empty", and a pager that blanks says the
  // second when it means the first.
  busy?: boolean
  className?: string
}) {
  const pageCount = Math.max(1, Math.ceil(total / limit))

  // The render clamps below, but clamping the *display* alone is not enough: the
  // page index is the caller's state and it is what the query is keyed on, so a
  // filter that shrinks the result set under a reader on page 4 leaves the list
  // fetching offset 75 of 20 - an empty table - while this pager says "page 2 of
  // 2" with both directions disabled and no control that gets them back. Telling
  // the caller is the only thing that repairs the actual read.
  //
  // Guarded on `total > 0` rather than firing unconditionally, because a total
  // of 0 is also what a first load looks like: without the guard, a link shared
  // as ?page=6 was clamped to 0 in the same tick it mounted, before the total it
  // was legitimate against had arrived. Zero results have no page to be on, so
  // leaving the index alone there costs nothing.
  useEffect(() => {
    if (total > 0 && page > pageCount - 1) onPageChange(pageCount - 1)
  }, [page, pageCount, total, onPageChange])

  // A pager under a five-row table is chrome that says nothing - there is
  // nowhere to go and the count is already the row count - and a pager over an
  // empty result set has no page to name. Everything else renders, including a
  // single page the caller is sitting past: the effect above is about to move
  // them, and vanishing in the meantime is how the "empty page 7 of 6" dead end
  // became unescapable in the first place.
  if (total === 0 || (total <= limit && page <= 0)) return null

  // Clamped, because the page number is the caller's state and the total is the
  // server's: a filter that shrinks the result set under a reader sitting on
  // page 4 left this rendering "showing 31 to 20 of 20" on "page 4 of 2", with
  // prev enabled and next disabled. Showing the last page instead is the answer
  // that is at least true.
  const current = Math.min(Math.max(page, 0), pageCount - 1)
  const from = total === 0 ? 0 : current * limit + 1
  const to = Math.min(total, (current + 1) * limit)

  return (
    // A nav landmark with a name, so the pager is somewhere a screen reader can
    // jump to rather than two unlabelled buttons at the end of a long table.
    // flex-col at the narrow end: at 375px the range line and the controls do
    // not share a row without one of them being squeezed to nothing.
    <nav
      aria-label="pagination"
      aria-busy={busy}
      className={cn(
        'mt-4 flex flex-col gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      {/* tabular-nums so the range does not jitter as the counts change width
          under a poll - the same reason the page indicator has it. */}
      <span className={cn('tabular-nums', busy && 'opacity-60')}>
        showing {formatCount(from)} to {formatCount(to)} of {formatCount(total)}
      </span>
      <div className="flex items-center gap-2">
        {pageCount > JUMP_PAGES && (
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="first page"
            disabled={current <= 0}
            onClick={() => onPageChange(0)}
          >
            <ChevronsLeft aria-hidden />
          </Button>
        )}
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="previous page"
          disabled={current <= 0}
          onClick={() => onPageChange(current - 1)}
        >
          <ChevronLeft aria-hidden />
        </Button>
        {/* role="status" so moving between pages is announced: focus stays on
            the chevron, which keeps its own name, so without this the only
            change a screen reader user gets is the table quietly swapping under
            them. It doubles as the marker for which page is current - there are
            no per-page buttons here for aria-current to sit on. */}
        <span role="status" className="tabular-nums">
          page {formatCount(current + 1)} of {formatCount(pageCount)}
        </span>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="next page"
          disabled={current + 1 >= pageCount}
          onClick={() => onPageChange(current + 1)}
        >
          <ChevronRight aria-hidden />
        </Button>
        {pageCount > JUMP_PAGES && (
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="last page"
            disabled={current + 1 >= pageCount}
            onClick={() => onPageChange(pageCount - 1)}
          >
            <ChevronsRight aria-hidden />
          </Button>
        )}
      </div>
    </nav>
  )
})
