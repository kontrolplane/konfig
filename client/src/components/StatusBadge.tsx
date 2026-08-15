import type { AgentStatus, TaskStatus } from '@/lib/api/types'
import { Badge } from '@/components/ui/badge'

// The tinted outcome variants are one design that differs only by hue, so the
// set reads as a family, and they carry the --success / --warning / --info
// tokens rather than a hand-written colour, which is what keeps a status
// legible in both themes. The mapping matches the run and step badges in
// orchestration-runs: a failure reads as a failure wherever an operator lands.
type StatusVariant = 'success' | 'warning' | 'error' | 'info' | 'secondary'

// Keyed by the full union so adding a status to types.ts fails the build here,
// instead of rendering as the solid default pill that means nothing.
const variant: Record<AgentStatus | TaskStatus, StatusVariant> = {
  // agent statuses
  online: 'success',
  // Not connected, but desired state is persisted and re-issued on reconnect,
  // so there is nothing for an operator to do: neutral, not a warning.
  offline: 'secondary',
  // Enrolled, so it is expected to answer over nats and isn't. The one agent
  // state that wants someone to look.
  unreachable: 'warning',
  // task statuses
  pending: 'secondary',
  running: 'info',
  completed: 'success',
  failed: 'error',
}

export function StatusBadge({ status }: { status: AgentStatus | TaskStatus }) {
  // The status word is the label, so hue only reinforces it: an operator who
  // cannot separate the amber pill from the green one still reads the fleet.
  return <Badge variant={variant[status]}>{status}</Badge>
}
