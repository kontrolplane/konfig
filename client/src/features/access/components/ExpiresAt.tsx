import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// When an invitation link stops working.
//
// A live invitation expires in the future, which relativeTime() (and so
// DateTooltip) can only phrase as the past ("3d ago"), so the absolute date is
// the honest form here. The instant still travels with it, per the date-tooltip
// rule: dateTime for machines, the hidden copy for screen readers, the tooltip
// for anyone hovering to check which timezone that date is in - and never a tab
// stop, because a date is prose rather than a control.
//
// It lived in invite/View.tsx while the pending-invitations list on the users
// page hand-rolled its own version: a `<span tabIndex={0}>` whose only copy of
// the instant was on hover, so a keyboard user got a stop that led nowhere and a
// screen reader got a bare date with no timezone. One component, both places.
export function ExpiresAt({
  date,
  prefix = 'the link expires ',
  className = 'text-ui text-muted-foreground',
}: {
  date: string
  prefix?: string
  className?: string
}) {
  const parsed = new Date(date)
  if (Number.isNaN(parsed.getTime())) return null
  const absolute = parsed.toLocaleString()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <time dateTime={date} className={className}>
          {prefix}
          {parsed.toLocaleDateString()}
          <span className="sr-only"> ({absolute})</span>
        </time>
      </TooltipTrigger>
      <TooltipContent>{absolute}</TooltipContent>
    </Tooltip>
  )
}
