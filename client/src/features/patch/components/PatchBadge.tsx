import { rowState, toRow, type PatchRow } from '../posture'
import { PATCH_STATE } from './patch-state'
import type { Agent } from '@/lib/api/types'
import { Badge } from '@/components/ui/badge'

// The two badges that read a host's patch posture. The vocabulary they read from
// - the label and the Badge variant for each state - lives in ./patch-state, so
// this file exports components and nothing else and keeps react-refresh.
export { PATCH_STATE } from './patch-state'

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
