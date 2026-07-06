import type { AgentStatus, TaskStatus } from '@/lib/api/types'
import { Badge } from '@/components/ui/badge'

// status variants: error/warning/success/info, all one design, differ only by color.
const variant = {
  // agent statuses
  online: 'success',
  offline: 'secondary',
  unreachable: 'warning',
  // task statuses
  pending: 'secondary',
  running: 'info',
  completed: 'success',
  failed: 'destructive',
} as const

export function StatusBadge({ status }: { status: AgentStatus | TaskStatus }) {
  return <Badge variant={variant[status]}>{status}</Badge>
}
