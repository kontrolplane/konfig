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

// A section label, shared across the agent panes for a consistent look.
function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
      {children}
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

// A compact summary tile for the at-a-glance row at the top of the overview.
function Tile({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Card className="gap-1 p-4">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="text-sm font-medium">{children}</div>
    </Card>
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
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Tile label="status">
          <StatusBadge status={agent.status} />
        </Tile>
        <Tile label="os / arch">
          {agent.facts?.os && agent.facts?.arch ? (
            <span className="font-mono">
              {agent.facts.os}/{agent.facts.arch}
            </span>
          ) : (
            <span className="text-muted-foreground">unknown</span>
          )}
        </Tile>
        <Tile label="cpus">
          {agent.facts?.cpus ? (
            <span className="font-mono">{agent.facts.cpus}</span>
          ) : (
            <span className="text-muted-foreground">unknown</span>
          )}
        </Tile>
        <Tile label="last seen">
          <span className="font-normal">
            <DateTooltip date={agent.last_seen} />
          </span>
        </Tile>
        <Tile label="converge">
          <ConvergeCounts summary={summary} className="font-normal" />
        </Tile>
      </div>

      <section>
        <SectionLabel>facts</SectionLabel>
        <Card className="gap-0 divide-y divide-border p-0">
          {facts.length === 0 && (
            <div className="px-4 py-2.5 text-sm text-muted-foreground">no facts reported yet.</div>
          )}
          {facts.map(([key, value]) => (
            <Row key={key} label={key}>
              <code className="text-[13px]">{value}</code>
            </Row>
          ))}
        </Card>
      </section>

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
        <SectionLabel>applied profiles</SectionLabel>
        <Card className="gap-0 divide-y divide-border p-0">
          {profiles && profiles.length > 0 ? (
            profiles.map((p) => (
              <div key={p.id} className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
                <span className="font-medium">{p.name}</span>
                <Badge variant="secondary">priority {p.priority}</Badge>
              </div>
            ))
          ) : (
            <div className="space-y-1 px-4 py-3">
              <div className="text-sm text-muted-foreground">no profiles apply to this agent.</div>
              <div className="text-xs text-muted-foreground">
                an agent only receives profiles if it enrolled with its organisation's agent token;
                a dev/global token leaves it outside any organisation.
              </div>
            </div>
          )}
        </Card>
      </section>
    </div>
  )
}
