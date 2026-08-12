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
import { KeyValueGrid } from '@/components/KeyValueGrid'
import { useAgent, useAgentId } from './agent'

// The built-in facts the agent always reports. hostname/ip read as identity; the
// rest describe the host's system. Everything else an agent sends is
// operator-defined and grouped under "custom facts".
const IDENTITY_FACTS = ['hostname', 'ip']
const SYSTEM_FACTS = [
  'os',
  'arch',
  'cpus',
  'memory',
  'kernel',
  'distro',
  'distro_version',
  'package_manager',
  'init',
]
const BUILT_IN_FACTS = new Set([...IDENTITY_FACTS, ...SYSTEM_FACTS])

// A titled group of related information.
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        {title}
      </h2>
      {children}
    </section>
  )
}

// One label/value row inside a divided card (identity, configuration).
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  )
}

// One cell of the liveness band. The cells share a single connected surface split
// by a hairline grid, so the row reads as one instrument panel.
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
  const { data: profiles } = useQuery(agentProfilesQuery(agentId))
  const { data: summaries } = useQuery(convergeSummaryQuery())
  if (!agent) return null

  const summary = summaries?.[agentId]
  const facts = agent.facts ?? {}

  // System facts, resolved to friendly labels and combined where it reads better
  // (os/arch, distro + version). Only the ones the agent actually reported show.
  const osArch = facts.os && facts.arch ? `${facts.os}/${facts.arch}` : facts.os || facts.arch
  const distro = facts.distro_version ? `${facts.distro} ${facts.distro_version}` : facts.distro
  const present = (fact: {
    label: string
    value?: string
  }): fact is { label: string; value: string } => Boolean(fact.value)

  // cpus/memory show in the glance band above; the rest describes the OS.
  const systemFacts = [
    { label: 'os / arch', value: osArch },
    { label: 'distro', value: distro },
    { label: 'kernel', value: facts.kernel },
    { label: 'init system', value: facts.init },
    { label: 'package manager', value: facts.package_manager },
  ].filter(present)

  // Anything the agent reported that is not a built-in fact is operator-defined.
  const customFacts = Object.entries(facts)
    .filter(([key]) => !BUILT_IN_FACTS.has(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, value]) => ({ label, value }))

  return (
    <div className="space-y-6">
      {/* Glance band: liveness, convergence, and capacity. The auto-fit grid
          fills cleanly whether memory (linux-only) is present or not. */}
      <Card className="overflow-hidden p-0">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-px bg-border">
          <Cell label="status">
            <StatusBadge status={agent.status} />
          </Cell>
          {facts.cpus && (
            <Cell label="cpus">
              <span className="font-mono">{facts.cpus}</span>
            </Cell>
          )}
          {facts.memory && (
            <Cell label="memory">
              <span className="font-mono">{facts.memory}</span>
            </Cell>
          )}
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

      {/* Who this agent is, and what configuration applies to it. */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Section title="identity">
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
            {facts.hostname && (
              <Row label="hostname">
                <span className="font-mono text-[13px]">{facts.hostname}</span>
              </Row>
            )}
            {facts.ip && (
              <Row label="ip address">
                <span className="font-mono text-[13px]">{facts.ip}</span>
              </Row>
            )}
          </Card>
        </Section>

        <Section title="configuration">
          <Card className="gap-0 divide-y divide-border p-0">
            <Row label="convergence">
              <ConvergeCounts summary={summary} className="justify-end font-normal" />
            </Row>
            {profiles && profiles.length > 0 ? (
              profiles.map((p) => (
                <Link
                  key={p.id}
                  to="/profiles/$profileId"
                  params={{ profileId: p.id }}
                  className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="min-w-0 truncate font-medium">{p.name}</span>
                  <Badge variant="secondary">priority {p.priority}</Badge>
                </Link>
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
        </Section>
      </div>

      {/* The host's system, then any operator-defined facts. */}
      <Section title="system">
        {systemFacts.length > 0 ? (
          <KeyValueGrid entries={systemFacts} />
        ) : (
          <Card className="px-4 py-3 text-sm text-muted-foreground">
            no system facts reported yet.
          </Card>
        )}
      </Section>

      {customFacts.length > 0 && (
        <Section title="custom facts">
          <KeyValueGrid entries={customFacts} />
        </Section>
      )}
    </div>
  )
}
