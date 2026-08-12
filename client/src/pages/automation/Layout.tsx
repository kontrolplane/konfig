import { Link, Outlet } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { History } from 'lucide-react'
import { reactorsQuery } from '@/lib/queries/reactors'
import { orchestrationsQuery } from '@/lib/queries/orchestrations'
import { schedulesQuery } from '@/lib/queries/schedules'
import { Button } from '@/components/ui/button'

// The runtime-behaviour section: reactors, orchestrations, and schedules. All
// three are declared in the git source and reconciled on sync, so they share
// one home rather than three separate nav entries.
const tabs = [
  { label: 'reactors', to: '/automation', exact: true },
  { label: 'orchestrations', to: '/automation/orchestrations', exact: false },
  { label: 'schedules', to: '/automation/schedules', exact: false },
] as const

export function Layout() {
  const { data: reactors } = useQuery(reactorsQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())
  const { data: schedules } = useQuery(schedulesQuery())

  // A per-tab count pill mirrors the agent detail nav, giving each tab's volume
  // at a glance without opening it.
  const counts: Record<string, number> = {
    reactors: reactors?.length ?? 0,
    orchestrations: orchestrations?.length ?? 0,
    schedules: schedules?.length ?? 0,
  }

  return (
    <div>
      <div className="mb-1 flex items-center gap-3">
        <h1 className="text-xl font-semibold">automation</h1>
        <Button size="sm" variant="outline" asChild className="ml-auto">
          <Link to="/orchestration-runs">
            <History />
            runs
          </Link>
        </Button>
      </div>
      <p className="mb-4 text-sm text-muted-foreground">
        reactors, orchestrations, and schedules, all declared in your git source and reconciled on
        sync.
      </p>

      <nav className="mb-6 flex gap-1 border-b border-border">
        {tabs.map((t) => (
          <Link
            key={t.label}
            to={t.to}
            activeOptions={{ exact: t.exact }}
            className="-mb-px inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
            activeProps={{ className: 'border-foreground font-medium text-foreground' }}
          >
            {t.label}
            {counts[t.label] > 0 && (
              <span className="rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground">
                {counts[t.label]}
              </span>
            )}
          </Link>
        ))}
      </nav>

      <Outlet />
    </div>
  )
}
