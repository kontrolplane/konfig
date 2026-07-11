import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { agentProfilesQuery } from '@/lib/queries/profiles'
import { Badge } from '@/components/ui/badge'
import { DateTooltip } from '@/components/DateTooltip'
import { StatusBadge } from '@/components/StatusBadge'
import { useAgent, useAgentId, useAgentTeams } from './agent'

function GroupHeader({ children }: { children: ReactNode }) {
  return (
    <div className="px-4 pt-3 text-[11px] uppercase tracking-wider text-muted-foreground">
      {children}
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  )
}

export function View() {
  const agentId = useAgentId()
  const { data: agent } = useAgent()
  const { data: teams } = useAgentTeams()
  const { data: profiles } = useQuery(agentProfilesQuery(agentId))
  if (!agent) return null

  // Facts are free-form key/value pairs reported by the agent (hostname, os,
  // arch, ...); render whatever it sent, sorted for stable reading.
  const facts = Object.entries(agent.facts ?? {}).sort(([a], [b]) => a.localeCompare(b))

  return (
    <div className="space-y-4">
    <div className="overflow-hidden rounded-xl border bg-card text-sm">
      <GroupHeader>facts</GroupHeader>
      <dl className="pb-1">
        {facts.length === 0 && (
          <div className="px-4 py-2.5 text-muted-foreground">no facts reported yet.</div>
        )}
        {facts.map(([key, value]) => (
          <Row key={key} label={key}>
            <code className="text-[13px]">{value}</code>
          </Row>
        ))}
      </dl>

      <div className="border-t border-border" />
      <GroupHeader>agent</GroupHeader>
      <dl className="pb-1">
        <Row label="agent id">
          <button
            onClick={() => copyToClipboard(agent.id, 'agent id copied')}
            className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground"
          >
            <code className="text-[13px]">{agent.id}</code>
            <Copy className="size-3 shrink-0" />
          </button>
        </Row>
        <Row label="status">
          <StatusBadge status={agent.status} />
        </Row>
        <Row label="last seen">
          <DateTooltip date={agent.last_seen} />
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
      </dl>
    </div>

    <div className="overflow-hidden rounded-xl border bg-card text-sm">
      <GroupHeader>applied profiles</GroupHeader>
      <div className="pb-1">
        {profiles && profiles.length > 0 ? (
          <ul>
            {profiles.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-4 px-4 py-2.5">
                <Link
                  to="/profiles/$profileId"
                  params={{ profileId: p.id }}
                  className="font-medium hover:underline"
                >
                  {p.name}
                </Link>
                <Badge variant="secondary">priority {p.priority}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-1 px-4 py-2.5">
            <div className="text-muted-foreground">no profiles apply to this agent.</div>
            <div className="text-xs text-muted-foreground">
              an agent only receives profiles if it enrolled with its organisation's agent token; a
              dev/global token leaves it outside any organisation.
            </div>
          </div>
        )}
      </div>
    </div>
    </div>
  )
}
