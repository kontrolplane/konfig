import { CircleCheck, CircleX } from 'lucide-react'
import { HintTooltip } from '@/components/HintTooltip'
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
// No summary at all means the controlplane has no converge on record for this
// agent, which is a real fleet state and the one thing here worth chasing.
//
// The counts are coerced rather than read straight off the summary, because they
// can be absent even when the summary is not: a controlplane older than the
// changed/managed split sends neither field, and `undefined + undefined`
// rendered as a literal "NaN applied" on every row of the fleet.
//
// Nothing changed and nothing out of place is almost every converge on a steady
// fleet. The resource count follows the word quietly, since "unchanged" alone
// cannot distinguish a host with a hundred managed resources from one with none,
// and a converge the controlplane could not size - an agent it has not
// dispatched to since it restarted - still says "unchanged": the run happened
// and found nothing to do, which is the part worth reporting.
export function ConvergeCounts({
  summary,
  className,
}: {
  summary?: ConvergeSummary
  className?: string
}) {
  if (!summary) {
    return <span className={cn('text-ui text-muted-foreground', className)}>not converged</span>
  }

  const changed = summary.changed ?? 0
  const managed = summary.managed ?? 0
  const notApplied = summary.not_applied ?? 0

  if (changed === 0 && notApplied === 0) {
    return (
      <div className={cn('flex flex-wrap items-center gap-x-1.5 text-ui', className)}>
        <HintTooltip
          hint={
            managed === 0
              ? 'the last converge found nothing to change'
              : `unchanged: ${managed} resource${managed === 1 ? '' : 's'} already in the desired state`
          }
          underline={false}
          className="font-medium text-muted-foreground"
        >
          unchanged
        </HintTooltip>
        {managed > 0 && (
          <>
            <span className="text-muted-foreground/60">&middot;</span>
            <span className="tabular-nums text-muted-foreground/60">{managed} managed</span>
          </>
        )}
      </div>
    )
  }

  return (
    <div
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-0.5 text-ui font-medium', className)}
    >
      {/* --success rather than a green-600/green-500 pair: the token already
          carries its own dark value, which is what this had to hand-write. */}
      {changed > 0 && (
        <span className="inline-flex items-center gap-1 text-success">
          <CircleCheck className="size-3.5" />
          {changed} changed
        </span>
      )}
      {/* The managed count keeps its place when something did change, so the
          "changed" number is read against the size of the host, not alone. */}
      {managed > 0 && (
        <HintTooltip
          hint={`${managed} already in the desired state`}
          underline={false}
          className="tabular-nums font-normal text-muted-foreground"
        >
          {managed} managed
        </HintTooltip>
      )}
      {notApplied > 0 && (
        <span className="inline-flex items-center gap-1 text-destructive">
          <CircleX className="size-3.5" />
          {notApplied} not applied
        </span>
      )}
    </div>
  )
}
