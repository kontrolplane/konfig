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
  const from = total === 0 ? 0 : page * limit + 1
  const to = Math.min(total, (page + 1) * limit)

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
          disabled={page <= 0}
          onClick={() => onPageChange(page - 1)}
        >
          <ChevronLeft />
        </Button>
        <span className="tabular-nums">
          page {page + 1} of {pageCount}
        </span>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="next page"
          disabled={page + 1 >= pageCount}
          onClick={() => onPageChange(page + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
}
