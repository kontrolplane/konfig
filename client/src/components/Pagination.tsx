import { useRef } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

// Everything a pager and the caller slicing the rows have to agree on, worked
// out once from the three numbers they both already have.
//
// It is exported because the clamp used to be private to the component, and the
// caller is the one slicing: the page number is the caller's state and the total
// is the server's, so when a filter shrinks the result set under a reader on
// page 4 the component quietly showed page 2 while the caller went on slicing
// rows 30-40 of a 20-row list. Two agent tabs had each copied
// `Math.max(1, Math.ceil(n / size))` and `Math.min(page, pageCount - 1)` back
// out of here verbatim to stay in step; the rest had not, and disagreed.
//
// `from`/`to` are the human range ("showing 26 to 50"), 1-indexed and inclusive.
// `start`/`end` are the slice indices for `rows.slice(start, end)`.
export function pageBounds(page: number, limit: number, total: number) {
  const pageCount = Math.max(1, Math.ceil(total / limit))
  // Clamped, because the two inputs can disagree: unclamped this rendered
  // "showing 31 to 20 of 20" on "page 4 of 2", with prev enabled and next
  // disabled. Showing the last page instead is the answer that is at least true.
  const current = Math.min(Math.max(page, 0), pageCount - 1)
  const start = current * limit
  const end = Math.min(total, start + limit)

  return { page: current, pageCount, start, end, from: total === 0 ? 0 : start + 1, to: end }
}

// Pagination renders a compact prev/next pager with a result range. Pages are
// 0-indexed; it renders nothing when everything fits on one page.
export function Pagination({
  page,
  limit,
  total,
  onPageChange,
  className,
}: {
  page: number
  limit: number
  total: number
  onPageChange: (page: number) => void
  className?: string
}) {
  const rangeRef = useRef<HTMLSpanElement>(null)

  // `page <= 0` as well as the fit, because hiding on the fit alone stranded
  // the reader: a filter that narrows the result set to ten rows under someone
  // sitting on page 3 removed the only control that could take them back to
  // page 1, leaving an empty table, no pager and no explanation while the
  // caller's `page` state stayed at 3. Out of range, the pager stays mounted
  // and says "page 1 of 1" with both controls disabled.
  if (total <= limit && page <= 0) return null

  const { page: current, pageCount, from, to } = pageBounds(page, limit, total)

  // Stepping to an end disables the button that was just pressed, and a focused
  // control that disables drops focus to <body> - a keyboard reader is thrown to
  // the top of the document in the middle of a list. The range line is the
  // nearest thing that says where they landed, so focus goes there instead.
  function go(next: number) {
    onPageChange(next)
    if (next <= 0 || next >= pageCount - 1) rangeRef.current?.focus()
  }

  return (
    // A landmark, so the pager is somewhere a screen reader can jump to rather
    // than an unnamed div between the table and the next section.
    <nav
      aria-label="pagination"
      className={cn(
        'mt-4 flex items-center justify-between text-sm text-muted-foreground',
        className,
      )}
    >
      {/* Live, because this line is the only statement of what changed: without
          it a page change is silent while the table swaps underneath. Also the
          focus target above, hence tabIndex. */}
      <span ref={rangeRef} tabIndex={-1} aria-live="polite" className="outline-none">
        showing {from} to {to} of {total}
      </span>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="previous page"
          disabled={current <= 0}
          onClick={() => go(current - 1)}
        >
          <ChevronLeft />
        </Button>
        <span className="tabular-nums">
          page {current + 1} of {pageCount}
        </span>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="next page"
          disabled={current + 1 >= pageCount}
          onClick={() => go(current + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </nav>
  )
}
