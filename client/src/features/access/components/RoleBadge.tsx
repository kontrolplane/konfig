import type { Role } from '@/lib/api/types'
import { Badge } from '@/components/ui/badge'

// Organisation role shown as a uniform neutral pill, so roles read consistently
// across the access pages (the label itself conveys the privilege level).
export function RoleBadge({ role }: { role: Role }) {
  return <Badge variant="secondary">{role}</Badge>
}
