import type { ReactNode } from 'react'
import type { AgentStatus } from '@/lib/api/types'
import { StatusBadge } from '@/components/StatusBadge'

// One row of the agent status reference: the real status badge beside its
// meaning, so the docs match exactly what the rest of the app renders. A
// term/description pair, so the badge is announced as the label of its meaning
// rather than as loose text next to it; the rows live in a `dl` in the section.
export function StatusRow({ status, children }: { status: AgentStatus; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3">
      <dt className="w-28 shrink-0">
        <StatusBadge status={status} />
      </dt>
      <dd className="text-ui leading-relaxed text-muted-foreground">{children}</dd>
    </div>
  )
}
