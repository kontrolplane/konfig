import { cn } from '@/lib/utils'
import type { OrchestrationRunStatus, StepStatus } from '@/lib/api/types'
import { Progress } from '@/components/ui/progress'

// How far a fan-out got, drawn rather than counted.
//
// The same ordered steps were being rendered three different ways across this
// feature: a bar hand-rolled as a div inside a div on the run detail, and the
// bare string "3/5 complete" on the runs list, so one run looked like two
// unrelated objects depending on which page an operator was standing on. One
// component on top of the shadcn `progress` primitive, so the geometry is the
// same wherever a fan-out appears and none of it is hand-rolled.
//
// The tone carries the outcome, not just the fill: a bar at 100% on a failed
// step is not the same fact as a bar at 100% on a succeeded one, and colour is
// the only thing left to say so once the width has run out. It is applied to
// the primitive's indicator slot rather than to the root, because the primitive
// hardcodes `bg-primary` on the part that is actually coloured.
const tone: Record<StepStatus | OrchestrationRunStatus, string> = {
  succeeded: '[&_[data-slot=progress-indicator]]:bg-primary',
  running: '[&_[data-slot=progress-indicator]]:bg-primary/60',
  pending: '[&_[data-slot=progress-indicator]]:bg-muted-foreground/30',
  failed: '[&_[data-slot=progress-indicator]]:bg-destructive',
  skipped: '[&_[data-slot=progress-indicator]]:bg-muted-foreground/40',
}

// aria-hidden throughout: every call site prints the underlying count beside the
// bar, so announcing it a second time as a percentage says nothing new and says
// it in a different unit. A bar that is the *only* statement of progress must
// not use this.
export function StepProgress({
  value,
  total,
  status,
  className,
}: {
  value: number
  total: number
  status: StepStatus | OrchestrationRunStatus
  className?: string
}) {
  const done = total > 0 ? Math.min(Math.max(value / total, 0), 1) : 0

  return <Progress aria-hidden value={done * 100} className={cn(tone[status], className)} />
}
