import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'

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
  if (total <= limit) return null

  const pageCount = Math.max(1, Math.ceil(total / limit))
  // Clamped, because the page number is the caller's state and the total is the
  // server's: a filter that shrinks the result set under a reader sitting on
  // page 4 left this rendering "showing 31 to 20 of 20" on "page 4 of 2", with
  // prev enabled and next disabled. Showing the last page instead is the answer
  // that is at least true.
  const current = Math.min(Math.max(page, 0), pageCount - 1)
  const from = total === 0 ? 0 : current * limit + 1
  const to = Math.min(total, (current + 1) * limit)

  return (
    <div
      className={cn(
        'mt-4 flex items-center justify-between text-sm text-muted-foreground',
        className,
      )}
    >
      <span>
        showing {from} to {to} of {total}
      </span>
      <div className="flex items-center gap-2">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="previous page"
          disabled={current <= 0}
          onClick={() => onPageChange(current - 1)}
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
          onClick={() => onPageChange(current + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
}
