import type { AgentStatus, OrchestrationRunStatus, StepStatus, TaskStatus } from '@/lib/api/types'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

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

// The status word is the label, so hue only reinforces it: an operator who
// cannot separate the amber pill from the green one still reads the fleet.
export function StatusBadge({ status }: { status: AgentStatus | TaskStatus }) {
  return <Badge variant={variant[status]}>{status}</Badge>
}

// Run and step outcomes, keyed by their generated unions for the same reason
// the map above is: a status added in pkg/types fails the build here rather
// than falling through to the solid default pill, which means nothing.
//
// These lived inline on the orchestrations page, the orchestration-runs page
// and the events feed - three copies of one mapping, two of which reached for
// `destructive` where the third used `error`. The two render near-identically
// today, which is exactly what made the drift invisible: retune either variant
// and half the console's failures change colour. One map, one answer.
const runVariant: Record<OrchestrationRunStatus, StatusVariant> = {
  running: 'info',
  succeeded: 'success',
  failed: 'error',
}

export function RunStatusBadge({ status }: { status: OrchestrationRunStatus }) {
  return <Badge variant={runVariant[status]}>{status}</Badge>
}

const stepVariant: Record<StepStatus, StatusVariant> = {
  pending: 'secondary',
  running: 'info',
  succeeded: 'success',
  failed: 'error',
  skipped: 'secondary',
}

export function StepStatusBadge({ status }: { status: StepStatus }) {
  return <Badge variant={stepVariant[status]}>{status}</Badge>
}

// The same mapping for a status that arrived as a free-form string off the
// wire (the event stream), where the typed badges cannot be used. Falls back to
// neutral rather than to the solid default pill.
export function outcomeVariant(status: string, failed: boolean): StatusVariant {
  if (failed) return 'error'
  if (status === 'running') return 'info'
  if (status === 'pending' || status === 'skipped') return 'secondary'
  if (status === 'succeeded' || status === 'completed') return 'success'
  return 'secondary'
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
//
// Fill is a second channel, because hue on its own is not one. The three were
// the same circle in three colours, and the mitigations underneath - the sr-only
// word and the tooltip - are for assistive tech and for a pointer; neither helps
// the sighted colour-blind operator scanning a list of two hundred agents, which
// is the reader this dot was invented for. So the three differ in greyscale too:
// online is solid, offline is hollow (nothing filled in, which is what "not
// connected" looks like), and unreachable is solid inside a halo you can
// actually see - the one state that wants somebody to look.
const dot: Record<AgentStatus, string> = {
  online: 'bg-success ring-success/20',
  offline: 'border border-muted-foreground/60 bg-transparent ring-muted-foreground/10',
  unreachable: 'bg-warning ring-warning/50',
}

// Colour alone does not survive a monochrome display or a colour-blind
// operator, and dropping the badge drops the word that carried the meaning - so
// the status is stated for assistive technology and on hover, and the dot
// itself stays out of the accessibility tree rather than being read as an
// unlabelled graphic.
//
// The hover copy goes through the console's own Tooltip rather than a native
// `title`: `title` is unreachable by keyboard, arrives after a browser-owned
// delay, cannot be styled, and - the reason it matters here - bypasses the
// disable-tooltips preference that ui/tooltip.tsx implements for every other
// hint in the app. The sr-only text stays regardless, so the status is still
// announced when tooltips are switched off.
export function StatusDot({ status, className }: { status: AgentStatus; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('inline-flex shrink-0 items-center', className)}>
          <span aria-hidden className={cn('size-2.5 rounded-full ring-4', dot[status])} />
          <span className="sr-only">{status}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{status}</TooltipContent>
    </Tooltip>
  )
}
