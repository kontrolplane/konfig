import type { ComponentProps } from 'react'

import { rowState, toRow, type PatchRow, type PatchState } from '../posture'
import type { Agent } from '@/lib/api/types'
import { Badge } from '@/components/ui/badge'

// One vocabulary for a host's patch posture, wherever it appears.
//
// The patch page is not the only place this shows now - the dashboard counts it,
// the fleet list badges it, an agent's own page leads with it - and four surfaces
// each deciding what "security updates" looks like is four surfaces that drift
// apart. The label and the colour are decided once, here.
//
// Through Badge's variants rather than hand-written colours, which is what those
// variants exist for: a call site writing `text-amber-600 dark:text-amber-400`
// gets the dark half wrong and stops matching the pages either side of it.
type BadgeVariant = ComponentProps<typeof Badge>['variant']

export const PATCH_STATE: Record<PatchState, { label: string; variant: BadgeVariant }> = {
  security: { label: 'security updates', variant: 'error' },
  reboot: { label: 'reboot pending', variant: 'warning' },
  pending: { label: 'updates pending', variant: 'info' },
  clean: { label: 'up to date', variant: 'success' },
  // Neither an alarm nor an all-clear. A host that reported nothing has not told
  // anybody it is patched, and every surface has to keep that distinction or the
  // fleet reads as cleaner than it is.
  unknown: { label: 'not reported', variant: 'secondary' },
}

export function PatchBadge({ row }: { row: PatchRow }) {
  const state = PATCH_STATE[rowState(row)]
  return <Badge variant={state.variant}>{state.label}</Badge>
}

// The compact form for a list row, where a badge on every host would be noise:
// it shows only the states an operator has to act on, and renders nothing for a
// host that is up to date or has said nothing.
//
// Silence for `unknown` is deliberate and is the one judgement worth stating. On
// the patch page, where the reader came to audit coverage, "not reported" is the
// headline. In a fleet list, where they came for something else, a badge on every
// host that predates these facts would bury the two that need patching.
export function PatchFlag({ agent }: { agent: Agent }) {
  const state = rowState(toRow(agent))
  if (state !== 'security' && state !== 'reboot') return null

  const { label, variant } = PATCH_STATE[state]
  return <Badge variant={variant}>{label}</Badge>
}
