import { Link, Outlet } from '@tanstack/react-router'
import { History } from 'lucide-react'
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
            className="-mb-px border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
            activeProps={{ className: 'border-foreground text-foreground' }}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      <Outlet />
    </div>
  )
}
