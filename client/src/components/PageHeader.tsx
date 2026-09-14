import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'

// The count beside a title. Extracted because the automation hub rendered its
// own on nav cards with different padding and no vertical padding, so the same
// pill was visibly two sizes on one screen. It is a Badge rather than a
// hand-rolled span for the same reason: `secondary` is already this design.
//
// `count` stays a `number`, which is what keeps this out of the `data-verbatim`
// story: index.css lowercases `[data-slot='badge']`, so a pill carrying a unit
// ("1.5 KB", "3 MiB") would render it mis-cased. Digits have no case, so there
// is nothing here to misreport - but widen this prop to a string or a ReactNode
// and the Badge needs `data-verbatim`, because the value would then be
// somebody else's text inside our chrome.
export function CountPill({ count, className }: { count: number; className?: string }) {
  return (
    <Badge variant="secondary" className={cn('rounded-full tabular-nums', className)}>
      {count}
    </Badge>
  )
}

// The standard list-page header: title, an optional count pill, and a one-line
// description underneath. Mirrors the agents page so every section reads the
// same. `action` sits on the right of the title row (e.g. a link/button).
//
// `className` is threaded through because four feature pages re-typed
// `text-xl font-semibold` rather than use this component, purely because they
// needed to adjust its margin.
export function PageHeader({
  title,
  count,
  description,
  action,
  className,
}: {
  // Our own copy, not data: every call site passes a static noun ('agents',
  // 'audit', 'patch posture'), and index.css lowercases every h1 as chrome.
  // A hostname or a person's name passed here would render lowercased, which
  // misreports it - that belongs in a DetailPage title, which carries
  // `data-verbatim` for exactly this reason, or in the description.
  title: string
  count?: number
  description?: ReactNode
  action?: ReactNode
  className?: string
}) {
  return (
    <div className={cn('mb-4', className)}>
      {/* flex-wrap so the action drops to its own line rather than pushing the
          row past the viewport: on a 375px phone, "source" plus its two sync
          buttons is wider than the inset, and a title row that overflows scrolls
          the whole page sideways. ml-auto still right-aligns it once it wraps. */}
      <div className="flex flex-wrap items-center gap-2.5">
        <h1 className="text-xl font-semibold">{title}</h1>
        {/* Hidden at zero rather than rendering "0". Every list page passes
            `count={items.length}` unconditionally - above its own pending and
            error branches - so zero is also what an unanswered request and a
            failed one look like. A pill reading 0 beside a loading skeleton
            claims an empty fleet the console has not been told about, and the
            empty state below already says the thing an operator needs. A page
            that genuinely wants to assert zero has to gate on `isSuccess`, and
            this would need an explicit opt-in prop. */}
        {count != null && count > 0 && <CountPill count={count} />}
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {/* Capped measure: prose past ~90 characters a line is hard to track back
          to the next line, and these pages are as wide as the window. */}
      {description && <p className="mt-1 max-w-3xl text-ui text-muted-foreground">{description}</p>}
    </div>
  )
}
