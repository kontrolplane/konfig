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
import { Link } from '@tanstack/react-router'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { AgentDryRunDialog } from '@/components/AgentDryRunDialog'
import type { ResourceSource } from '@/lib/api/types'
import { useAgentId, useAgentState } from '../agent'

// One item in a compact resource list: a name, its source layer, a set of
// summary chips, and an optional code body (a command, a managed block, …).
interface Row {
  name: string
  source?: ResourceSource
  badges: string[]
  body?: string
}

const linkClass = 'font-medium text-foreground hover:underline'

// A muted label naming the layer a resource came from — the profile and/or
// module are clickable, so the profile → module → manual-apply chain that
// produced this resource is navigable instead of implicit.
function SourceLabel({ source }: { source?: ResourceSource }) {
  if (!source) return null

  if (source.origin === 'module' && source.module_id) {
    return (
      <span className="text-xs text-muted-foreground">
        from module{' '}
        <Link to="/modules/$moduleId" params={{ moduleId: source.module_id }} className={linkClass}>
          {source.module_name}
        </Link>{' '}
        via profile{' '}
        {source.profile_id ? (
          <Link
            to="/profiles/$profileId"
            params={{ profileId: source.profile_id }}
            className={linkClass}
          >
            {source.profile_name}
          </Link>
        ) : (
          source.profile_name
        )}
      </span>
    )
  }

  if (source.origin === 'profile' && source.profile_id) {
    return (
      <span className="text-xs text-muted-foreground">
        from profile{' '}
        <Link
          to="/profiles/$profileId"
          params={{ profileId: source.profile_id }}
          className={linkClass}
        >
          {source.profile_name}
        </Link>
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

  return (
    <div>
      {header}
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
              badges: chips(b.ensure, b.path),
              body: b.block,
            }))}
          />
        )}
      </div>
    </div>
  )
}
