import { relativeTime } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// Relative time ("3h ago") with the full timestamp on hover, for timezone
// clarity (AGENTS.md: always pair a date with a tooltip).

// An absolute instant an operator can correlate against a log. `timeStyle:
// 'long'` is chosen over the default toLocaleString() specifically because it
// carries the zone: "14:03" alone is ambiguous on a page where the reader, the
// controlplane and the agent are routinely in three different ones, and
// correlating a converge against a controlplane log is the reason anyone opens
// this tooltip.
const ABSOLUTE: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'long' }

// A clock a minute out is noise; an agent and the controlplane are not
// ntp-synced to the second. Past that it is skew, and the note below says so.
const SKEW_TOLERANCE = 60_000

export function DateTooltip({
  date,
  className,
}: {
  // Widened past `string` because the fields this renders are nullable on the
  // wire - `last_run_at`, `last_synced_at`, `orphaned_at`, `converged_at` - so a
  // schedule that has never run is the ordinary case rather than the
  // pathological one. Matches relativeTime's own signature.
  date?: string | null
  className?: string
}) {
  const at = date ? new Date(date) : undefined
  const valid = at !== undefined && !Number.isNaN(at.getTime())

  // Nothing arrived. "unknown" rather than "never", because the console knows
  // only that it was not told; and rather than a blank, which reads as a
  // rendering fault. It is the word lib/utils and the rest of the console
  // already use for a value that never came.
  if (!date) return <span className={className}>unknown</span>

  // Something arrived and it is not a timestamp. relativeTime already answers
  // "unknown" here, but it cannot also hand back what it was given, and a <time>
  // with an unparseable dateTime is not a machine-readable instant - so this
  // branch owns both: the console's word for it on the line, the raw value kept
  // for whoever has to work out which side produced it.
  if (!valid) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className={className}>
            unknown
            <span className="sr-only" data-verbatim>
              {' '}
              (not a timestamp: {date})
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent data-verbatim>not a timestamp: {date}</TooltipContent>
      </Tooltip>
    )
  }

  const absolute = at.toLocaleString(undefined, ABSOLUTE)
  // relativeTime deliberately renders a future instant as "just now" rather
  // than going negative, and that decision is its own (lib/utils.ts explains
  // it, lib/utils.test.ts pins it). It leaves nothing saying *why* something
  // that has not happened yet reads as having just happened, which is what an
  // operator chasing an ordering problem is actually looking at. This component
  // owns the absolute pairing, so the note belongs here: the word on the line
  // stays the one the rest of the console uses, and the reason sits beside the
  // timestamp that gives it away.
  const skewed = at.getTime() - Date.now() > SKEW_TOLERANCE
  const detail = skewed ? `${absolute}, ahead of this browser's clock` : absolute

  return (
    <Tooltip>
      {/* A date is prose, not a control, so the trigger is never a tab stop:
          these dates sit inside row links (a run in an orchestration's recent
          runs), and a focusable child there gives an operator tabbing down the
          list two stops per row, the inner one leading nowhere. That means the
          exact instant cannot be hover-only: dateTime carries it machine
          readably and the hidden copy is what a screen reader reads out, so
          nobody has to land focus here to learn when something happened. A
          native title= would say the same thing, but it would stack a second
          browser tooltip on top of the styled one.

          data-verbatim because a formatted timestamp is data: these land inside
          nav, buttons and card titles, all of which index.css lowercases, and
          "Sep 14" rendered as "sep 14" is the console restating what it was
          told rather than styling itself. */}
      <TooltipTrigger asChild>
        <time data-verbatim dateTime={date} className={className}>
          {relativeTime(date)}
          <span className="sr-only"> ({detail})</span>
        </time>
      </TooltipTrigger>
      {/* The utc instant beside the local one, because correlating a converge
          against a controlplane log means reading both and doing the arithmetic
          in neither. data-verbatim for the same reason as the trigger:
          tooltip-content is one of index.css's lowercasing selectors. */}
      <TooltipContent data-verbatim>
        {detail} · {at.toISOString()}
      </TooltipContent>
    </Tooltip>
  )
}
