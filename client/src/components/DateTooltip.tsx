import { relativeTime } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// Relative time ("3h ago") with the full timestamp on hover, for timezone
// clarity (AGENTS.md: always pair a date with a tooltip).
export function DateTooltip({ date, className }: { date: string; className?: string }) {
  const absolute = new Date(date).toLocaleString()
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
      <TooltipTrigger asChild>
        <time dateTime={date} className={className}>
          {relativeTime(date)}
          <span className="sr-only"> ({absolute})</span>
        </time>
      </TooltipTrigger>
      <TooltipContent>{absolute}</TooltipContent>
    </Tooltip>
  )
}
