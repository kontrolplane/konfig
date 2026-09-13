import { relativeTime } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// Relative time ("3h ago") with the full timestamp on hover, for timezone
// clarity (AGENTS.md: always pair a date with a tooltip).
export function DateTooltip({ date, className }: { date: string; className?: string }) {
  // timeZoneName, because timezone clarity is the entire reason this tooltip
  // exists and a bare toLocaleString() has none: "9/13/2026, 3:04:05 PM" does
  // not say whether that is the reader's zone or the controlplane's, which is
  // the one question an operator comparing a converge against a deploy is
  // asking. The month is spelled out for the same reason a locale default is
  // not enough - 3/9 and 9/3 are the same string in two locales.
  //
  // Component options rather than dateStyle/timeStyle: Intl rejects the two
  // families together, so `{ dateStyle, timeStyle, timeZoneName }` throws
  // `TypeError: Invalid option` at render and takes down every page that shows
  // a timestamp. Written out, it produces the same reading and keeps the zone.
  const absolute = new Date(date).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  })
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
          browser tooltip on top of the styled one. */}
      {/* data-verbatim on both copies: index.css lowercases chrome, and
          [data-slot='tooltip-content'] is in that list, so the timestamp came
          out as "3:04:05 pm" - and "13 sep 2026" in a non-US locale. A rendered
          instant is data the Intl formatter owns, not console voice. */}
      <TooltipTrigger asChild>
        <time dateTime={date} className={className}>
          {relativeTime(date)}
          <span data-verbatim className="sr-only">
            {' '}
            ({absolute})
          </span>
        </time>
      </TooltipTrigger>
      <TooltipContent data-verbatim>{absolute}</TooltipContent>
    </Tooltip>
  )
}
