import { CircleCheck, CircleX } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ConvergeSummary } from '@/lib/api/types'

// Compact applied vs not-applied resource counts from an agent's last converge:
// a green count in the desired state, a red count that failed or was skipped.
// Nothing meaningful to show until the agent has converged.
export function ConvergeCounts({
  summary,
  className,
}: {
  summary?: ConvergeSummary
  className?: string
}) {
  if (!summary || (summary.applied === 0 && summary.not_applied === 0)) {
    return <span className={cn('text-xs text-muted-foreground', className)}>not converged</span>
  }

  return (
    <div
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs font-medium', className)}
    >
      <span
        title={`${summary.applied} applied`}
        className="inline-flex items-center gap-1 text-green-600 dark:text-green-500"
      >
        <CircleCheck className="size-3.5" />
        {summary.applied} applied
      </span>
      {summary.not_applied > 0 && (
        <span
          title={`${summary.not_applied} not applied`}
          className="inline-flex items-center gap-1 text-destructive"
        >
          <CircleX className="size-3.5" />
          {summary.not_applied} not applied
        </span>
      )}
    </div>
  )
}
