import type { ComponentProps } from 'react'

import type { PatchState } from '../posture'
import type { Badge } from '@/components/ui/badge'

// One vocabulary for a host's patch posture, wherever it appears.
//
// The patch page is not the only place this shows now - the dashboard counts it,
// the fleet list badges it, an agent's own page leads with it - and four surfaces
// each deciding what "security updates" looks like is four surfaces that drift
// apart. The label and the colour are decided once, here.
//
// Through Badge's variants rather than hand-written colours, which is what those
// variants exist for: a call site writing `text-amber-600 dark:text-amber-400`
// gets the dark half wrong and stops matching the pages either side of it - and
// index.css records what that cost when this file did it, a warning colour
// measured at 2.93:1 on the pills reporting whether the fleet was healthy.
//
// It sits in its own module rather than beside the components that read it
// because a file that exports both a component and a constant loses react-refresh
// for the whole module (`react-refresh/only-export-components`): editing this
// table would remount the fleet list rather than re-render it. PatchBadge.tsx
// re-exports it, so every import path that existed still resolves.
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
