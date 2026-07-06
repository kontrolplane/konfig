import { relativeTime } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// Relative time ("3h ago") with the full timestamp on hover, for timezone
// clarity (AGENTS.md: always pair a date with a tooltip).
export function DateTooltip({ date, className }: { date: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={className}>
          {relativeTime(date)}
        </span>
      </TooltipTrigger>
      <TooltipContent>{new Date(date).toLocaleString()}</TooltipContent>
    </Tooltip>
  )
}
