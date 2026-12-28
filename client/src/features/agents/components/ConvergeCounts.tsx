import { memo, type ReactNode } from 'react'
import { CircleCheck, CircleX } from 'lucide-react'
import { HintTooltip } from '@/components/HintTooltip'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import type { ConvergeSummary } from '@/lib/api/types'

// One of this component's explanatory readings, as a tooltip where that is
// allowed and as plain text plus an sr-only explanation where it is not. See
// the `hints` prop for why it has to be able to be both.
//
// The em dash rather than a colon or a bare space: read aloud it separates the
// label from its explanation as a pause, which is what the tooltip's own
// appearance does visually.
function Reading({
  hints,
  hint,
  className,
  children,
}: {
  hints: boolean
  hint: string
  className?: string
  children: ReactNode
}) {
  if (hints) {
    return (
      <HintTooltip hint={hint} underline={false} className={className}>
        {children}
      </HintTooltip>
    )
  }

  return (
    <span className={className}>
      {children}
      <span className="sr-only"> &mdash; {hint}</span>
    </span>
  )
}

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
//
// Memoised because the fleet list renders one per agent, thousands on a large
// fleet, under two ten-second polls. Its props are a summary object that
// structural sharing keeps identical while that host's counts are unchanged,
// three booleans and a literal class string, so a poll that moved one host's
// counts renders one of these rather than all of them.
export const ConvergeCounts = memo(function ConvergeCounts({
  summary,
  // The two readings an absent summary cannot carry on its own, and the reason
  // they are props here rather than branches at each call site.
  //
  // A failed roll-up read and a first load both leave `summary` undefined, so
  // both of them rendered "not converged" - a statement about the fleet, and
  // the one line on an agent row worth chasing. An unreachable controlplane
  // therefore sent an operator hunting a converge that had in fact run fine,
  // and on a poll the same cell flickered through it every ten seconds. Zero is
  // the worse half of the same mistake: a count of nothing because the query
  // failed reads as a healthy machine, which is the most consequential misreport
  // available on this page.
  //
  // Both default to false, so the two existing call sites keep the behaviour
  // they already hand-roll around this component (see the notes in
  // `views/View.tsx` and `views/$agentId/View.tsx`) and can hand it over here
  // instead. Names and treatments follow `Stat`'s `loading`/`error`, which
  // answered the same question first.
  loading = false,
  error = false,
  // Whether the two explanatory readings may be tooltips.
  //
  // They have to be able to stop being tooltips, because `HintTooltip` is a
  // real `<button>` (deliberately - its own comment records the focusable-span
  // it replaced) and the fleet list renders this component inside a card-wide
  // `<Link>`. A button inside an anchor is interactive content nested in
  // interactive content: invalid HTML, undefined activation behaviour, and two
  // extra tab stops on every card - so tabbing a 200-host fleet took 600 stops
  // instead of 200, which is the exact cost `RowLink`/`RowName` exist to avoid.
  //
  // `hints={false}` keeps the sentence and drops the control: the hint moves
  // into `sr-only` text on the same element, so a screen reader still reads
  // "unchanged - the last converge found nothing to change" and only the
  // pointer affordance is lost. That is the right way round. A pointer user on
  // the fleet list is one click from the agent page, which renders this
  // component outside an anchor and keeps the tooltip; a keyboard user cannot
  // opt out of the tab stops.
  hints = true,
  className,
}: {
  summary?: ConvergeSummary
  loading?: boolean
  error?: boolean
  hints?: boolean
  className?: string
}) {
  // §1's order: pending, then error, then the data readings. Branching the other
  // way lets a stale error paint over a first load that is still in flight.
  if (loading) {
    return (
      // aria-busy on the element whose content is being swapped, and the word
      // rather than the bar is what is announced: ui/skeleton is decoration and
      // already carries aria-hidden, so without the sr-only line this cell read
      // as empty - which is indistinguishable from a host that has never
      // converged. Not role="status": the fleet list draws one of these per row
      // and two hundred live regions announcing in turn is the noise §2 exists
      // to stop.
      <span aria-busy className={cn('inline-flex items-center', className)}>
        <Skeleton className="h-4 w-24" />
        <span className="sr-only">loading convergence</span>
      </span>
    )
  }

  if (error) {
    // Not an em dash, and not a zero. This sits at text-ui in a row of words,
    // so the words fit - and §2 does not let "we could not ask" be carried by a
    // glyph. The wording matches what the fleet list renders for the same state,
    // so the two surfaces cannot drift into two sentences for one fact.
    return (
      <span className={cn('text-ui text-muted-foreground', className)}>
        convergence unavailable
      </span>
    )
  }

  if (!summary) {
    return <span className={cn('text-ui text-muted-foreground', className)}>not converged</span>
  }

  const changed = summary.changed ?? 0
  const managed = summary.managed ?? 0
  const notApplied = summary.not_applied ?? 0

  if (changed === 0 && notApplied === 0) {
    return (
      <div className={cn('flex flex-wrap items-center gap-x-1.5 text-ui', className)}>
        <Reading
          hints={hints}
          hint={
            managed === 0
              ? 'the last converge found nothing to change'
              : `unchanged: ${managed} resource${managed === 1 ? '' : 's'} already in the desired state`
          }
          className="font-medium text-muted-foreground"
        >
          unchanged
        </Reading>
        {managed > 0 && (
          <>
            <span className="text-muted-foreground/60">&middot;</span>
            {/* Full muted foreground, not /60: the middot beside it is
                decoration and can sit back, but this is a count, and a 60%
                tint of muted text falls well under 4.5:1 in the light theme. */}
            <span className="tabular-nums text-muted-foreground">{managed} managed</span>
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
      {/* aria-hidden on both icons: the word beside each count says the same
          thing, and §2 wants the colour and the glyph to be the redundant half
          rather than the carrier. tabular-nums so the numbers do not shift
          under the reader on a ten-second poll. */}
      {changed > 0 && (
        <span className="inline-flex items-center gap-1 tabular-nums text-success">
          <CircleCheck aria-hidden className="size-3.5" />
          {changed} changed
        </span>
      )}
      {/* The managed count keeps its place when something did change, so the
          "changed" number is read against the size of the host, not alone. */}
      {managed > 0 && (
        <Reading
          hints={hints}
          hint={`${managed} already in the desired state`}
          className="tabular-nums font-normal text-muted-foreground"
        >
          {managed} managed
        </Reading>
      )}
      {notApplied > 0 && (
        <span className="inline-flex items-center gap-1 tabular-nums text-destructive">
          <CircleX aria-hidden className="size-3.5" />
          {notApplied} not applied
        </span>
      )}
    </div>
  )
})
