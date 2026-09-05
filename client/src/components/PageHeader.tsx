import type { ReactNode } from 'react'

// The standard list-page header: title, an optional count pill, and a one-line
// description underneath. Mirrors the agents page so every section reads the
// same. `action` sits on the right of the title row (e.g. a link/button).
export function PageHeader({
  title,
  count,
  description,
  action,
}: {
  title: string
  count?: number
  description?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="mb-4">
      <div className="flex items-center gap-2.5">
        <h1 className="text-xl font-semibold">{title}</h1>
        {count != null && count > 0 && (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
            {count}
          </span>
        )}
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {/* Capped measure: prose past ~90 characters a line is hard to track back
          to the next line, and these pages are as wide as the window. */}
      {description && (
        <p className="mt-1 max-w-3xl text-[13px] text-muted-foreground">{description}</p>
      )}
    </div>
  )
}
