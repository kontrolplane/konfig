import { Link, Outlet } from '@tanstack/react-router'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusBadge } from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useAgent, useAgentId } from './agent'

const tabs = [
  { label: 'overview', to: '/agents/$agentId', exact: true },
  { label: 'tasks', to: '/agents/$agentId/tasks', exact: false },
  { label: 'state', to: '/agents/$agentId/state', exact: false },
  { label: 'apply', to: '/agents/$agentId/apply', exact: false },
  { label: 'run', to: '/agents/$agentId/run', exact: false },
  { label: 'settings', to: '/agents/$agentId/settings', exact: false },
] as const

export function Layout() {
  const agentId = useAgentId()
  const { data: agent, isLoading } = useAgent()
  const queryClient = useQueryClient()
  const fetching = useIsFetching() > 0

  return (
    <div>
      <Link
        to="/agents"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
        agents
      </Link>

      {isLoading ? (
        <Skeleton className="mb-4 h-7 w-48" />
      ) : !agent ? (
        <h1 className="mb-4 text-xl font-semibold">agent not found</h1>
      ) : (
        <>
          <div className="mb-1 flex items-center gap-3">
            <h1 className="text-xl font-semibold">{agent.name}</h1>
            <StatusBadge status={agent.status} />
            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-auto"
              aria-label="refresh"
              disabled={fetching}
              onClick={() => queryClient.invalidateQueries()}
            >
              <RefreshCw className={cn('size-4', fetching && 'animate-spin')} />
            </Button>
          </div>
          <p className="mb-4 text-sm text-muted-foreground">
            <code className="text-[13px]">{agent.id}</code> &middot; last seen{' '}
            <DateTooltip date={agent.last_seen} />
          </p>

          <nav className="mb-6 flex gap-1 border-b border-border">
            {tabs.map((t) => (
              <Link
                key={t.label}
                to={t.to}
                params={{ agentId }}
                activeOptions={{ exact: t.exact }}
                className="-mb-px border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
                activeProps={{ className: 'border-foreground text-foreground' }}
              >
                {t.label}
              </Link>
            ))}
          </nav>

          <Outlet />
        </>
      )}
    </div>
  )
}
