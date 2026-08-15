import { CircleCheck, CircleX } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { ConvergeSummary } from '@/lib/api/types'

// What an agent's last converge did, compactly: what it changed, what was already
// in the desired state, and what failed or was skipped.
//
// A steady fleet converges every few minutes and changes nothing, which is the
// healthy case and the overwhelming majority of runs. Those used to read as a
// green "12 applied" — the count is true (twelve resources are in their desired
// state) but the sentence claims work that did not happen, and on a fleet list
// every row said it at once. A run that touched nothing now says so, in grey:
// nothing to read, nothing to check.
export function ConvergeCounts({
  summary,
  className,
}: {
  summary?: ConvergeSummary
  className?: string
}) {
  // No summary at all: the controlplane has no converge on record for this agent,
  // which is a real fleet state and the one thing here worth chasing.
  if (!summary) {
    return <span className={cn('text-xs text-muted-foreground', className)}>not converged</span>
  }

  // Coerced rather than read straight off the summary, because the counts can be
  // absent even when the summary is not: a controlplane older than the
  // changed/managed split sends neither field, and `undefined + undefined`
  // rendered as a literal "NaN applied" on every row of the fleet.
  const changed = summary.changed ?? 0
  const managed = summary.managed ?? 0
  const notApplied = summary.not_applied ?? 0

  // A summary arrived and carried nothing this console can read. That is not the
  // same as an agent that never converged, and must not borrow its words: an
  // operator reading "not converged" against a healthy host goes hunting drift
  // that is not there. Say the counts are missing, which is all that is known.
  if (changed + managed + notApplied === 0) {
    return (
      <span
        className={cn('text-xs text-muted-foreground', className)}
        title="the controlplane returned a converge summary without resource counts"
      >
        convergence unavailable
      </span>
    )
  }

  // Nothing changed and nothing is out of place: the whole outcome is one word.
  // The resource count follows it quietly, because "unchanged" on its own cannot
  // distinguish a host with a hundred managed resources from one with none.
  if (changed === 0 && notApplied === 0) {
    return (
      <div
        className={cn('flex flex-wrap items-center gap-x-1.5 text-xs', className)}
        title={`unchanged: ${managed} resource${managed === 1 ? '' : 's'} already in the desired state`}
      >
        <span className="font-medium text-muted-foreground">unchanged</span>
        <span className="text-muted-foreground/60">&middot;</span>
        <span className="tabular-nums text-muted-foreground/60">{managed} managed</span>
      </div>
    )
  }

  return (
    <div
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs font-medium', className)}
    >
      {/* --success rather than a green-600/green-500 pair: the token already
          carries its own dark value, which is what this had to hand-write. */}
      {changed > 0 && (
        <span title={`${changed} changed`} className="inline-flex items-center gap-1 text-success">
          <CircleCheck className="size-3.5" />
          {changed} changed
        </span>
      )}
      {/* The managed count keeps its place when something did change, so the
          "changed" number is read against the size of the host, not alone. */}
      {managed > 0 && (
        <span
          title={`${managed} already in the desired state`}
          className="tabular-nums font-normal text-muted-foreground"
        >
          {managed} managed
        </span>
      )}
      {notApplied > 0 && (
        <span
          title={`${notApplied} not applied`}
          className="inline-flex items-center gap-1 text-destructive"
        >
          <CircleX className="size-3.5" />
          {notApplied} not applied
        </span>
      )}
    </div>
  )
}
