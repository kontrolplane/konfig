import { Link, Outlet } from '@tanstack/react-router'
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Copy, RefreshCw } from 'lucide-react'
import { cn, copyToClipboard } from '@/lib/utils'
import { convergeSummaryQuery } from '@/features/agents/queries'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusDot } from '@/components/StatusBadge'
import { AgentDryRunDialog } from '@/features/agents/components/AgentDryRunDialog'
import { ConvergeNowButton } from '@/features/agents/components/ConvergeNowButton'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { usePatchFeature } from '@/features/patch/enabled'
import { useAgent, useAgentId } from './agent'

// The operator-defined facts worth surfacing in the header for at-a-glance
// context on every tab; whichever are present are shown as chips.
const HEADER_FACTS = ['role', 'environment'] as const

const tabs = [
  { label: 'overview', to: '/agents/$agentId', exact: true },
  { label: 'tasks', to: '/agents/$agentId/tasks', exact: false },
  { label: 'state', to: '/agents/$agentId/state', exact: false },
  // Beside state, deliberately: one is what the host is told to hold, the other
  // is what it reported holding. Shown only where the patch feature is on - the
  // inventory behind it is collected for that feature and the read 404s without
  // it (see @/features/patch/enabled).
  { label: 'packages', to: '/agents/$agentId/packages', exact: false },
  { label: 'settings', to: '/agents/$agentId/settings', exact: false },
] as const

export function Layout() {
  const agentId = useAgentId()
  const { data: agent, isLoading } = useAgent()
  const { data: summaries } = useQuery(convergeSummaryQuery())
  const queryClient = useQueryClient()
  const fetching = useIsFetching() > 0
  const { enabled: patchEnabled } = usePatchFeature()
  const visibleTabs = patchEnabled ? tabs : tabs.filter((t) => t.label !== 'packages')

  // Resources not in their desired state on this agent's last converge; shown as
  // a red count on the state tab so drift or failures are visible from the nav.
  const notApplied = summaries?.[agentId]?.not_applied ?? 0

  return (
    <div>
      <Link
        to="/agents"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        agents
      </Link>

      {isLoading ? (
        <div className="mb-6 space-y-2">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-4 w-72" />
        </div>
      ) : !agent ? (
        <Card className="flex flex-col items-center gap-2 py-16 text-center">
          <p className="font-medium">agent not found</p>
          <p className="text-sm text-muted-foreground">
            it may have been deregistered.{' '}
            <Link to="/agents" className="underline underline-offset-4">
              back to agents
            </Link>
          </p>
        </Card>
      ) : (
        <>
          <div className="mb-1 flex flex-wrap items-center gap-2">
            {/* Leads the name here for the same reason it does in the list, so an
                operator arriving from a card sees liveness in the same place. */}
            <StatusDot status={agent.status} />
            <h1 className="min-w-0 truncate text-xl font-semibold">{agent.name}</h1>
            {HEADER_FACTS.map((key) =>
              agent.facts?.[key] ? (
                <Badge key={key} variant="secondary" className="font-mono font-normal">
                  {key}={agent.facts[key]}
                </Badge>
              ) : null,
            )}
            <div className="ml-auto flex items-center gap-2">
              <AgentDryRunDialog agentId={agentId} />
              {/* Beside the dry run, so preview then apply is one sequence in one
                  place rather than a preview here and an apply on the CLI. */}
              <ConvergeNowButton agentId={agentId} label={agent.name} />
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="refresh"
                disabled={fetching}
                onClick={() => queryClient.invalidateQueries()}
              >
                <RefreshCw aria-hidden className={cn('size-4', fetching && 'animate-spin')} />
              </Button>
            </div>
          </div>
          <p className="mb-4 text-sm text-muted-foreground">
            <button
              type="button"
              onClick={() => copyToClipboard(agent.id, 'agent id copied')}
              className="inline-flex items-center gap-1.5 align-middle hover:text-foreground"
            >
              <code className="text-[13px]">{agent.id}</code>
              <Copy aria-hidden className="size-3 shrink-0" />
              {/* The id itself is the button's visible label, so name the action
                  for screen readers that would otherwise just hear the id. */}
              <span className="sr-only">copy agent id</span>
            </button>{' '}
            <span className="text-muted-foreground/40">&middot;</span> last seen{' '}
            <DateTooltip date={agent.last_seen} />
          </p>

          <nav aria-label="agent sections" className="mb-6 border-b border-border">
            <ul className="-mb-px flex gap-1">
              {/* each item is flex so the anchor fills its row and the active 2px
                  underline lands on the nav's border, not a baseline above it. */}
              {visibleTabs.map((t) => (
                <li key={t.label} className="flex">
                  <Link
                    to={t.to}
                    params={{ agentId }}
                    activeOptions={{ exact: t.exact }}
                    className="inline-flex items-center gap-1.5 border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
                    activeProps={{
                      className: 'border-foreground font-medium text-foreground',
                      'aria-current': 'page',
                    }}
                  >
                    {t.label}
                    {t.label === 'state' && notApplied > 0 && (
                      <span className="rounded-full bg-destructive/10 px-1.5 text-xs font-medium tabular-nums text-destructive">
                        {notApplied}
                        {/* The red pill alone reads as a bare number out of
                            context, so spell out what it counts. */}
                        <span className="sr-only"> resources not applied</span>
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <Outlet />
        </>
      )}
    </div>
  )
}
