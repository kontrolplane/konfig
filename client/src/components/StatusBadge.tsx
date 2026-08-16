import type { AgentStatus, TaskStatus } from '@/lib/api/types'
import { cn } from '@/lib/utils'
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

// The leading status light: a small dot with a soft ring, read at a glance in
// place of a text badge, which is what an agent list wants when the name is the
// thing being scanned and liveness is the qualifier on it.
//
// It carries the same --success / --warning tokens the badge does rather than a
// hand-written `bg-green-500`, so the two cannot drift and the dark variant is
// the token's problem rather than each call site's. Offline is deliberately the
// muted foreground and not a hue: desired state is persisted and re-issued on
// reconnect, so an offline agent wants no attention.
const dot: Record<AgentStatus, string> = {
  online: 'bg-success ring-success/20',
  offline: 'bg-muted-foreground/40 ring-muted-foreground/10',
  unreachable: 'bg-warning ring-warning/20',
}

export function StatusDot({ status, className }: { status: AgentStatus; className?: string }) {
  // Colour alone does not survive a monochrome display or a colour-blind
  // operator, and dropping the badge drops the word that carried the meaning -
  // so the status is stated for assistive technology and on hover, and the dot
  // itself stays out of the accessibility tree rather than being read as an
  // unlabelled graphic.
  return (
    <span className={cn('inline-flex shrink-0 items-center', className)} title={status}>
      <span aria-hidden className={cn('size-2.5 rounded-full ring-4', dot[status])} />
      <span className="sr-only">{status}</span>
    </span>
  )
}
