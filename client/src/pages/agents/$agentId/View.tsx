import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { convergeSummaryQuery } from '@/lib/queries/agents'
import { agentProfilesQuery } from '@/lib/queries/profiles'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { ConvergeCounts } from '@/components/ConvergeCounts'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusBadge } from '@/components/StatusBadge'
import { useAgent, useAgentId, useAgentTeams } from './agent'

// A section label, shared across the agent panes for a consistent look. An
// optional count sits alongside it, matching the state pane's header style.
function SectionLabel({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <h2 className="mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {children}
      {count !== undefined && count > 0 && (
        <span className="text-muted-foreground/60">{count}</span>
      )}
    </h2>
  )
}

// One label/value row in a detail card.
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  )
}

// One cell of the identity band. The cells share a single connected surface
// (see the Card wrapper below) split by a hairline grid, so the row reads as one
// instrument panel rather than a strip of floating tiles — matching the
// dashboard's attached-stat pattern.
function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 bg-card px-5 py-4">
      <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="text-sm font-medium">{children}</div>
    </div>
  )
}

export function View() {
  const agentId = useAgentId()
  const { data: agent } = useAgent()
  const { data: teams } = useAgentTeams()
  const { data: profiles } = useQuery(agentProfilesQuery(agentId))
  const { data: summaries } = useQuery(convergeSummaryQuery())
  if (!agent) return null

  const summary = summaries?.[agentId]

  // Facts are free-form key/value pairs reported by the agent (hostname, os,
  // arch, ...); render whatever it sent, sorted for stable reading.
  const facts = Object.entries(agent.facts ?? {}).sort(([a], [b]) => a.localeCompare(b))

  return (
    <div className="space-y-6">
      <Card className="overflow-hidden p-0">
        <div className="grid grid-cols-2 gap-px bg-border sm:grid-cols-3 lg:grid-cols-5">
          <Cell label="status">
            <StatusBadge status={agent.status} />
          </Cell>
          <Cell label="os / arch">
            {agent.facts?.os && agent.facts?.arch ? (
              <span className="font-mono">
                {agent.facts.os}/{agent.facts.arch}
              </span>
            ) : (
              <span className="text-muted-foreground">unknown</span>
            )}
          </Cell>
          <Cell label="cpus">
            {agent.facts?.cpus ? (
              <span className="font-mono">{agent.facts.cpus}</span>
            ) : (
              <span className="text-muted-foreground">unknown</span>
            )}
          </Cell>
          <Cell label="last seen">
            <span className="font-normal">
              <DateTooltip date={agent.last_seen} />
            </span>
          </Cell>
          <Cell label="converge">
            <ConvergeCounts summary={summary} className="font-normal" />
          </Cell>
        </div>
      </Card>

      {/* Facts fill the width as a tiled multi-column grid rather than one tall
          column, so a wide screen packs them 2-3 across. */}
      <section>
        <SectionLabel count={facts.length}>facts</SectionLabel>
        {facts.length === 0 ? (
          <Card className="px-4 py-3 text-sm text-muted-foreground">no facts reported yet.</Card>
        ) : (
          <Card className="p-4">
            <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
              {facts.map(([key, value]) => (
                <div
                  key={key}
                  className="flex items-baseline justify-between gap-3 rounded-md bg-muted/40 px-3 py-2"
                >
                  <dt className="shrink-0 text-xs text-muted-foreground" title={key}>
                    {key}
                  </dt>
                  <dd className="truncate font-mono text-[13px]" title={value}>
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
          </Card>
        )}
      </section>

      {/* agent and applied profiles sit side by side on wide screens, each a
          rectangle filling its column. */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section>
          <SectionLabel>agent</SectionLabel>
          <Card className="gap-0 divide-y divide-border p-0">
            <Row label="agent id">
              <button
                onClick={() => copyToClipboard(agent.id, 'agent id copied')}
                className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
              >
                <code className="text-[13px]">{agent.id}</code>
                <Copy className="size-3 shrink-0" />
              </button>
            </Row>
            <Row label="teams">
              {teams && teams.length > 0 ? (
                <div className="flex flex-wrap justify-end gap-1">
                  {teams.map((t) => (
                    <Link key={t.id} to="/access/teams" search={{ team: t.id }}>
                      <Badge variant="secondary" className="hover:bg-secondary/70">
                        {t.name}
                      </Badge>
                    </Link>
                  ))}
                </div>
              ) : (
                <span className="text-muted-foreground">none</span>
              )}
            </Row>
          </Card>
        </section>

        <section>
          <SectionLabel count={profiles?.length}>applied profiles</SectionLabel>
          <Card className="gap-0 divide-y divide-border p-0">
            {profiles && profiles.length > 0 ? (
              profiles.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm"
                >
                  <span className="font-medium">{p.name}</span>
                  <Badge variant="secondary">priority {p.priority}</Badge>
                </div>
              ))
            ) : (
              <div className="space-y-1 px-4 py-3">
                <div className="text-sm text-muted-foreground">
                  no profiles apply to this agent.
                </div>
                <div className="text-xs text-muted-foreground">
                  an agent only receives profiles if it enrolled with its organisation's agent
                  token; a dev/global token leaves it outside any organisation.
                </div>
              </div>
            )}
          </Card>
        </section>
      </div>
    </div>
  )
}
