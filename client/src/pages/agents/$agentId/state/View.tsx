import {
  Archive,
  Boxes,
  Clock,
  FileText,
  FolderGit2,
  HardDrive,
  Layers,
  Puzzle,
  SlidersHorizontal,
  Terminal,
  Users,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { AgentDryRunDialog } from '@/components/AgentDryRunDialog'
import { DateTooltip } from '@/components/DateTooltip'
import type { ResourceOutcome, ResourceSource } from '@/lib/api/types'
import { useAgentId, useAgentState } from '../agent'

// One item in a compact resource list: a name, its source layer, the outcome of
// the last converge, a set of summary chips, and an optional code body.
interface Row {
  name: string
  source?: ResourceSource
  outcome?: ResourceOutcome
  badges: string[]
  body?: string
}

const nameClass = 'font-medium text-foreground'

// How each converge outcome is labelled and coloured. "ready" is the wire value
// "unchanged": the resource was already in its desired state, which is a good
// outcome, so it reads as ready rather than as a neutral non-event.
const OUTCOME: Record<ResourceOutcome, { label: string; variant: 'success' | 'outline' | 'error' | 'warning' }> = {
  applied: { label: 'applied', variant: 'success' },
  unchanged: { label: 'ready', variant: 'outline' },
  failed: { label: 'failed', variant: 'error' },
  skipped: { label: 'skipped', variant: 'warning' },
}

// A badge showing whether the resource applied, was already in place (ready),
// failed, or was skipped on the last converge. Nothing until the agent converges.
function OutcomeBadge({ outcome }: { outcome?: ResourceOutcome }) {
  if (!outcome) return null
  const o = OUTCOME[outcome]
  return <Badge variant={o.variant}>{o.label}</Badge>
}

// A muted label naming the layer a resource came from: the profile → module →
// manual-apply chain that produced this resource. Profiles and modules are
// managed in the git source, so the names are shown but not linked.
function SourceLabel({ source }: { source?: ResourceSource }) {
  if (!source) return null

  if (source.origin === 'module' && source.module_id) {
    return (
      <span className="text-xs text-muted-foreground">
        from module <span className={nameClass}>{source.module_name}</span> via profile{' '}
        <span className={nameClass}>{source.profile_name}</span>
      </span>
    )
  }

  if (source.origin === 'profile' && source.profile_id) {
    return (
      <span className="text-xs text-muted-foreground">
        from profile <span className={nameClass}>{source.profile_name}</span>
      </span>
    )
  }

  return <span className="text-xs text-muted-foreground">from manual apply</span>
}

function RowSection({ icon, label, rows }: { icon: ReactNode; label: string; rows: Row[] }) {
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
        {icon} {label}
      </h2>
      <Card className="gap-0 divide-y divide-border p-0">
        {rows.map((row) => (
          <div key={row.name}>
            <div className="flex flex-wrap items-center gap-2 px-4 py-3">
              <span className="font-mono text-sm">{row.name}</span>
              <SourceLabel source={row.source} />
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <OutcomeBadge outcome={row.outcome} />
                {row.badges.map((b) => (
                  <Badge key={b} variant="secondary" className="font-mono">
                    {b}
                  </Badge>
                ))}
              </div>
            </div>
            {row.body && (
              <pre className="overflow-x-auto border-t border-border bg-muted/30 px-4 py-3 font-mono text-xs">
                {row.body}
              </pre>
            )}
          </div>
        ))}
      </Card>
    </section>
  )
}

export function View() {
  const agentId = useAgentId()
  const { data: state, isLoading } = useAgentState()

  const header = (
    <div className="mb-4 flex items-start justify-between gap-4">
      <div className="space-y-1">
        <h2 className="text-sm font-medium text-muted-foreground">desired state</h2>
        <p className="text-xs text-muted-foreground">
          the merged result of every profile matching this agent plus its manual apply, rendered
          with matched values. the agent reconverges to exactly this on a schedule, so nothing
          changes once it matches.
        </p>
      </div>
      <AgentDryRunDialog agentId={agentId} />
    </div>
  )

  if (isLoading && !state) {
    return (
      <div>
        {header}
        <div className="space-y-4">
          {Array.from({ length: 2 }).map((_, i) => (
            <Skeleton key={i} className="h-32 rounded-xl" />
          ))}
        </div>
      </div>
    )
  }

  // Every resource kind the server can return; empty when nothing is applied.
  const isEmpty =
    !state ||
    (state.files.length === 0 &&
      state.packages.length === 0 &&
      state.services.length === 0 &&
      state.commands.length === 0 &&
      state.users.length === 0 &&
      state.groups.length === 0 &&
      state.crons.length === 0 &&
      state.gits.length === 0 &&
      state.archives.length === 0 &&
      state.sysctls.length === 0 &&
      state.mounts.length === 0 &&
      state.kernel_modules.length === 0 &&
      state.lines.length === 0 &&
      state.blocks.length === 0)

  if (isEmpty) {
    return (
      <div>
        {header}
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
            <div className="rounded-full bg-muted p-3 text-muted-foreground">
              <FileText className="size-6" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">no desired state applied yet</p>
              <p className="text-sm text-muted-foreground">
                apply a config from the apply tab and its resources will show up here.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  // Only truthy values become chips, so optional fields stay out of the way.
  const chips = (...values: (string | undefined)[]) => values.filter((v): v is string => !!v)

  // The layer that contributed a resource, keyed by its "<type>.<name>" id.
  const sourceOf = (id: string) => state.sources?.[id]

  // The outcome of the last converge for a resource, same id.
  const outcomeOf = (id: string) => state.outcomes?.[id]

  // Per-outcome counts for the summary line, in report order.
  const outcomeValues = Object.values(state.outcomes ?? {})
  const summary = (['failed', 'skipped', 'applied', 'unchanged'] as ResourceOutcome[])
    .map((o) => ({ outcome: o, count: outcomeValues.filter((v) => v === o).length }))
    .filter((entry) => entry.count > 0)

  return (
    <div>
      {header}
      <Card className="mb-4 p-0">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          {state.converged_at ? (
            <span className="text-xs text-muted-foreground">
              last converged <DateTooltip date={state.converged_at} className="text-foreground" />
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">not converged yet</span>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {summary.map(({ outcome, count }) => (
              <Badge key={outcome} variant={OUTCOME[outcome].variant}>
                {count} {OUTCOME[outcome].label}
              </Badge>
            ))}
          </div>
        </div>
      </Card>
      <div className="space-y-6">
        {state.files.length > 0 && (
          <section className="space-y-3">
            <h2 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
              <FileText className="size-4" /> files
            </h2>
            {state.files.map((f) => (
              <Card key={f.name} className="gap-0 overflow-hidden p-0">
                <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                  <span className="text-sm font-medium">{f.name}</span>
                  <code className="text-xs text-muted-foreground">{f.path}</code>
                  <SourceLabel source={sourceOf(`file.${f.name}`)} />
                  <div className="ml-auto flex items-center gap-2">
                    <OutcomeBadge outcome={outcomeOf(`file.${f.name}`)} />
                    {(f.owner || f.group) && (
                      <Badge variant="secondary" className="font-mono">
                        {[f.owner, f.group].filter(Boolean).join(':')}
                      </Badge>
                    )}
                    {f.mode && (
                      <Badge variant="secondary" className="font-mono">
                        {f.mode}
                      </Badge>
                    )}
                  </div>
                </div>
                {f.content && (
                  <pre className="overflow-x-auto border-t border-border bg-muted/30 px-4 py-3 font-mono text-xs">
                    {f.content}
                  </pre>
                )}
              </Card>
            ))}
          </section>
        )}

        {state.packages.length > 0 && (
          <RowSection
            icon={<Boxes className="size-4" />}
            label="packages"
            rows={state.packages.map((p) => ({
              name: p.name,
              source: sourceOf(`package.${p.name}`),
              outcome: outcomeOf(`package.${p.name}`),
              badges: [p.ensure],
            }))}
          />
        )}

        {state.services.length > 0 && (
          <RowSection
            icon={<Layers className="size-4" />}
            label="services"
            rows={state.services.map((s) => ({
              name: s.name,
              source: sourceOf(`service.${s.name}`),
              outcome: outcomeOf(`service.${s.name}`),
              badges: [s.ensure],
            }))}
          />
        )}

        {state.commands.length > 0 && (
          <RowSection
            icon={<Terminal className="size-4" />}
            label="commands"
            rows={state.commands.map((c) => ({
              name: c.name,
              source: sourceOf(`cmd.${c.name}`),
              outcome: outcomeOf(`cmd.${c.name}`),
              badges: chips(
                c.creates && `creates ${c.creates}`,
                c.unless && 'unless',
                c.onlyif && 'onlyif',
              ),
              body: c.run,
            }))}
          />
        )}

        {state.users.length > 0 && (
          <RowSection
            icon={<Users className="size-4" />}
            label="users"
            rows={state.users.map((u) => ({
              name: u.name,
              source: sourceOf(`user.${u.name}`),
              outcome: outcomeOf(`user.${u.name}`),
              badges: chips(u.ensure, u.uid && `uid ${u.uid}`, u.shell),
            }))}
          />
        )}

        {state.groups.length > 0 && (
          <RowSection
            icon={<Users className="size-4" />}
            label="groups"
            rows={state.groups.map((g) => ({
              name: g.name,
              source: sourceOf(`group.${g.name}`),
              outcome: outcomeOf(`group.${g.name}`),
              badges: chips(g.ensure, g.gid && `gid ${g.gid}`),
            }))}
          />
        )}

        {state.crons.length > 0 && (
          <RowSection
            icon={<Clock className="size-4" />}
            label="crons"
            rows={state.crons.map((c) => ({
              name: c.name,
              source: sourceOf(`cron.${c.name}`),
              outcome: outcomeOf(`cron.${c.name}`),
              badges: chips(c.ensure, c.schedule, c.user),
              body: c.command,
            }))}
          />
        )}

        {state.gits.length > 0 && (
          <RowSection
            icon={<FolderGit2 className="size-4" />}
            label="git"
            rows={state.gits.map((g) => ({
              name: g.name,
              source: sourceOf(`git.${g.name}`),
              outcome: outcomeOf(`git.${g.name}`),
              badges: chips(g.path, g.rev),
              body: g.repo,
            }))}
          />
        )}

        {state.archives.length > 0 && (
          <RowSection
            icon={<Archive className="size-4" />}
            label="archives"
            rows={state.archives.map((a) => ({
              name: a.name,
              source: sourceOf(`archive.${a.name}`),
              outcome: outcomeOf(`archive.${a.name}`),
              badges: chips(a.path),
              body: a.source,
            }))}
          />
        )}

        {state.sysctls.length > 0 && (
          <RowSection
            icon={<SlidersHorizontal className="size-4" />}
            label="sysctls"
            rows={state.sysctls.map((s) => ({
              name: s.name,
              source: sourceOf(`sysctl.${s.name}`),
              outcome: outcomeOf(`sysctl.${s.name}`),
              badges: [s.value],
            }))}
          />
        )}

        {state.mounts.length > 0 && (
          <RowSection
            icon={<HardDrive className="size-4" />}
            label="mounts"
            rows={state.mounts.map((m) => ({
              name: m.name,
              source: sourceOf(`mount.${m.name}`),
              outcome: outcomeOf(`mount.${m.name}`),
              badges: chips(m.ensure, m.device, m.fstype),
            }))}
          />
        )}

        {state.kernel_modules.length > 0 && (
          <RowSection
            icon={<Puzzle className="size-4" />}
            label="kernel modules"
            rows={state.kernel_modules.map((k) => ({
              name: k.name,
              source: sourceOf(`kernel_module.${k.name}`),
              outcome: outcomeOf(`kernel_module.${k.name}`),
              badges: [k.ensure],
            }))}
          />
        )}

        {state.lines.length > 0 && (
          <RowSection
            icon={<FileText className="size-4" />}
            label="lines in file"
            rows={state.lines.map((l) => ({
              name: l.name,
              source: sourceOf(`line_in_file.${l.name}`),
              outcome: outcomeOf(`line_in_file.${l.name}`),
              badges: chips(l.ensure, l.path),
              body: l.line,
            }))}
          />
        )}

        {state.blocks.length > 0 && (
          <RowSection
            icon={<FileText className="size-4" />}
            label="blocks in file"
            rows={state.blocks.map((b) => ({
              name: b.name,
              source: sourceOf(`block_in_file.${b.name}`),
              outcome: outcomeOf(`block_in_file.${b.name}`),
              badges: chips(b.ensure, b.path),
              body: b.block,
            }))}
          />
        )}
      </div>
    </div>
  )
}
