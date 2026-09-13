import type { Role } from '@/lib/api/types'
import { ROLE_HELP } from '@/features/access/roles'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

// Organisation role shown as a uniform neutral pill, so roles read consistently
// across the access pages (the label itself conveys the privilege level).
//
// `explain` adds what the role actually grants. The three words were the only
// thing the console ever said about its permission model, so an owner scanning a
// member list had no way to learn what admin meant without opening the promotion
// dialog. The sentence is carried the way DateTooltip carries an instant - a
// tooltip for a pointer, an sr-only copy for a screen reader, no tab stop -
// because a pill is prose, not a control. It is opt-in because the locked rows
// on the users page already wrap the pill in a tooltip explaining why the row
// cannot be edited, and two tooltips on one element is one too many.
export function RoleBadge({ role, explain = false }: { role: Role; explain?: boolean }) {
  const badge = (
    <Badge variant="secondary">
      {role}
      {explain && <span className="sr-only"> - {ROLE_HELP[role]}</span>}
    </Badge>
  )
  if (!explain) return badge
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-64">{ROLE_HELP[role]}</TooltipContent>
    </Tooltip>
  )
}
