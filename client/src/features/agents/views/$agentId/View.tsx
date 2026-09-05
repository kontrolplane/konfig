import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  MemoryStick,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { convergeSummaryQuery } from '@/features/agents/queries'
import { agentProfilesQuery } from '@/features/profiles/queries'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { ConvergeCounts } from '@/features/agents/components/ConvergeCounts'
import { DateTooltip } from '@/components/DateTooltip'
import { DetailCard, DetailEmpty, DetailRow, DetailSection } from '@/components/Detail'
import { KeyValueGrid } from '@/components/KeyValueGrid'
import { PatchBadge } from '@/features/patch/components/PatchBadge'
import { usePatchFeature } from '@/features/patch/enabled'
import { rowState, toRow as toPatchRow } from '@/features/patch/posture'
import { Stat } from '@/components/Stat'
import { StatusBadge } from '@/components/StatusBadge'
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
  'pending_updates',
  'security_updates',
  'reboot_required',
]
const BUILT_IN_FACTS = new Set([...IDENTITY_FACTS, ...SYSTEM_FACTS])

// View is one agent's overview page.
//
// Patch posture is read through the patch feature's own reading of the facts, so
// this page and the patch page cannot disagree about what the same host is
// waiting on. A failed summary fetch must not fall through to "not converged":
// that is a real fleet state, and an operator would go hunting drift on the host
// instead of an unreachable controlplane.
//
// System facts are resolved to friendly labels and combined where it reads
// better, as os/arch and distro with version are, and only the ones the agent
// actually reported are shown. cpus and memory appear in the glance band above,
// so the rest of the list describes the OS.
// Anything the agent reported that is not a built-in fact is operator-defined.
export function View() {
  const agentId = useAgentId()
  const { data: agent } = useAgent()
  const {
    data: profiles,
    isLoading: profilesLoading,
    isError: profilesFailed,
  } = useQuery(agentProfilesQuery(agentId))
  const { data: summaries, isError: summariesFailed } = useQuery(convergeSummaryQuery())
  const { enabled: patchEnabled } = usePatchFeature()
  if (!agent) return null

  const summary = summaries?.[agentId]
  const facts = agent.facts ?? {}

  const patchRow = toPatchRow(agent)
  const posture = rowState(patchRow)
  const patchSummary = [
    patchRow.pending === null ? null : `${patchRow.pending} pending`,
    patchRow.security ? `${patchRow.security} security` : null,
    patchRow.rebootRequired ? 'reboot required' : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const converge = summariesFailed ? (
    <span className="text-xs text-muted-foreground">convergence unavailable</span>
  ) : (
    <ConvergeCounts summary={summary} />
  )

  const osArch = facts.os && facts.arch ? `${facts.os}/${facts.arch}` : facts.os || facts.arch
  const distro = facts.distro_version ? `${facts.distro} ${facts.distro_version}` : facts.distro
  const present = (fact: {
    label: string
    value?: string
  }): fact is { label: string; value: string } => Boolean(fact.value)

  const systemFacts = [
    { label: 'os / arch', value: osArch },
    { label: 'distro', value: distro },
    { label: 'kernel', value: facts.kernel },
    { label: 'init system', value: facts.init },
    { label: 'package manager', value: facts.package_manager },
  ].filter(present)

  const customFacts = Object.entries(facts)
    .filter(([key]) => !BUILT_IN_FACTS.has(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([label, value]) => ({ label, value }))

  return (
    <div className="space-y-6">
      {/* Glance band: liveness, convergence, and capacity. One card outline wraps a
          hairline grid (gap-px over bg-border) so the cells read as one instrument
          panel rather than floating tiles, and the auto-fit columns fill cleanly
          whether memory (linux-only) is present or not. */}
      <Card className="overflow-hidden p-0">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-px bg-border">
          <Stat
            size="compact"
            label="status"
            value={<StatusBadge status={agent.status} />}
            icon={<Activity aria-hidden className="size-4" />}
          />
          {facts.cpus && (
            <Stat
              size="compact"
              label="cpus"
              value={facts.cpus}
              icon={<Cpu aria-hidden className="size-4" />}
            />
          )}
          {facts.memory && (
            <Stat
              size="compact"
              label="memory"
              value={facts.memory}
              icon={<MemoryStick aria-hidden className="size-4" />}
            />
          )}
          <Stat
            size="compact"
            label="last seen"
            value={<DateTooltip date={agent.last_seen} />}
            icon={<Clock aria-hidden className="size-4" />}
          />
          <Stat
            size="compact"
            label="converge"
            value={converge}
            icon={<RefreshCw aria-hidden className="size-4" />}
          />
          {/* Patch posture beside liveness and convergence, because it answers
              the same kind of question about this host - and only when the host
              has actually said something, since a cell reading "up to date" for
              an agent that never reported would be the console vouching for it.
              Behind the feature's own switch too: the facts arrive whether or not
              the deployment opted in, and a cell about patching on a console with
              no patch page is an offer it cannot keep (see
              @/features/patch/enabled). */}
          {patchEnabled && posture !== 'unknown' && (
            <Stat
              size="compact"
              label="patch"
              value={<PatchBadge row={patchRow} />}
              icon={<ShieldAlert aria-hidden className="size-4" />}
              sub={patchSummary}
              alert={posture === 'security'}
            />
          )}
        </div>
      </Card>

      {/* Who this agent is, and what configuration applies to it. */}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <DetailSection label="identity">
          <DetailCard>
            <DetailRow label="agent id">
              <button
                type="button"
                title="copy agent id"
                onClick={() => copyToClipboard(agent.id, 'agent id copied')}
                className="inline-flex max-w-full items-center gap-1.5 text-muted-foreground hover:text-foreground"
              >
                <code className="break-all text-[13px]">{agent.id}</code>
                <Copy aria-hidden className="size-3 shrink-0" />
              </button>
            </DetailRow>
            {facts.hostname && (
              <DetailRow label="hostname">
                <span className="break-all font-mono text-[13px]">{facts.hostname}</span>
              </DetailRow>
            )}
            {/* An agent can report several addresses as one comma-separated fact,
                  so this value has to be free to wrap rather than widen the card. */}
            {facts.ip && (
              <DetailRow label="ip address">
                <span className="break-all font-mono text-[13px]">{facts.ip}</span>
              </DetailRow>
            )}
          </DetailCard>
        </DetailSection>

        <DetailSection label="configuration">
          <DetailCard>
            <DetailRow label="convergence">
              <div className="flex justify-end">{converge}</div>
            </DetailRow>
            {profilesLoading ? (
              <div className="space-y-2 px-4 py-3">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-5 w-28" />
              </div>
            ) : profilesFailed ? (
              <p className="px-4 py-3 text-sm text-muted-foreground">
                could not load the profiles for this agent; the request to the controlplane failed.
              </p>
            ) : profiles && profiles.length > 0 ? (
              profiles.map((p) => (
                <Link
                  key={p.id}
                  to="/profiles/$profileId"
                  params={{ profileId: p.id }}
                  className="group flex items-center gap-3 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                  <Badge variant="secondary" className="shrink-0 font-normal tabular-nums">
                    priority {p.priority}
                  </Badge>
                  <ChevronRight
                    aria-hidden
                    className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                  />
                </Link>
              ))
            ) : (
              <div className="space-y-1 px-4 py-3">
                <p className="text-sm text-muted-foreground">no profiles apply to this agent.</p>
                <p className="text-xs text-muted-foreground">
                  an agent only receives profiles if it enrolled with its organisation&apos;s agent
                  token; a dev/global token leaves it outside any organisation.
                </p>
              </div>
            )}
          </DetailCard>
        </DetailSection>
      </div>

      {/* The host's system, then any operator-defined facts. */}
      <DetailSection label="system">
        {systemFacts.length > 0 ? (
          <KeyValueGrid entries={systemFacts} />
        ) : (
          <DetailEmpty>no system facts reported yet.</DetailEmpty>
        )}
      </DetailSection>

      {customFacts.length > 0 && (
        <DetailSection label="custom facts">
          <KeyValueGrid entries={customFacts} />
        </DetailSection>
      )}
    </div>
  )
}
