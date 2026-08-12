import {
  Archive,
  Boxes,
  CircleCheck,
  CircleDot,
  CircleSlash,
  CircleX,
  Clock,
  FileText,
  FolderGit2,
  HardDrive,
  Layers,
  type LucideIcon,
  Pencil,
  Puzzle,
  SlidersHorizontal,
  Terminal,
  Users,
} from 'lucide-react'
import { Fragment, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DateTooltip } from '@/components/DateTooltip'
import { cn } from '@/lib/utils'
import type { ResourceOutcome, ResourceSource } from '@/lib/api/types'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'
import { useAgentState } from '../agent'

// One item in a compact resource list: a name, an optional detail (a path), the
// layer it was inherited from, the outcome of the last converge, summary chips,
// and an optional code body.
interface Row {
  name: string
  detail?: string
  source?: ResourceSource
  outcome?: ResourceOutcome
  badges: string[]
  body?: string
  // Highlights the body with the shared tokeniser, the same one the docs and the
  // config documents use. Omit it for bodies that are a bare url or path, where
  // colouring adds nothing.
  language?: CodeLanguage
}

// How each converge outcome is labelled and coloured. "managed" is the wire
// value "unchanged": the resource was already in its desired state, the healthy
// steady state, so it is green. "applied" (a change this run) is blue to stand
// out as activity; failures red, skips amber.
const OUTCOME: Record<ResourceOutcome, { label: string; className: string; Icon: LucideIcon }> = {
  unchanged: {
    label: 'managed',
    className: 'bg-green-500/10 text-green-600 dark:text-green-500',
    Icon: CircleCheck,
  },
  applied: {
    label: 'applied',
    className: 'bg-blue-500/10 text-blue-600 dark:text-blue-500',
    Icon: CircleDot,
  },
  failed: { label: 'failed', className: 'bg-destructive/10 text-destructive', Icon: CircleX },
  skipped: {
    label: 'skipped',
    className: 'bg-amber-500/10 text-amber-600 dark:text-amber-500',
    Icon: CircleSlash,
  },
}

// A coloured badge for a resource's converge outcome. With a count it reads
// "3 managed" for the header summary; without, just the label.
function OutcomeBadge({ outcome, count }: { outcome?: ResourceOutcome; count?: number }) {
  if (!outcome) return null
  const { label, className, Icon } = OUTCOME[outcome]
  return (
    <Badge variant="outline" className={cn('gap-1 border-transparent', className)}>
      <Icon />
      {count !== undefined ? `${count} ${label}` : label}
    </Badge>
  )
}

// A pill naming the layer a resource was inherited from: a matching profile, a
// module a profile includes (with the profile in the tooltip), or the per-agent
// manual apply. The icon carries the layer type so it scans at a glance.
function SourcePill({ source }: { source?: ResourceSource }) {
  if (!source) return null

  if (source.origin === 'module') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Badge variant="outline" className="gap-1 font-normal" tabIndex={0}>
            <Puzzle />
            {source.module_name}
          </Badge>
        </TooltipTrigger>
        <TooltipContent>
          module, included by profile <span className="font-medium">{source.profile_name}</span>
        </TooltipContent>
      </Tooltip>
    )
  }

  if (source.origin === 'profile') {
    return (
      <Badge variant="outline" className="gap-1 font-normal">
        <Layers />
        {source.profile_name}
      </Badge>
    )
  }

  return (
    <Badge variant="outline" className="gap-1 font-normal">
      <Pencil />
      manual
    </Badge>
  )
}

function RowSection({ icon, label, rows }: { icon: ReactNode; label: string; rows: Row[] }) {
  if (rows.length === 0) return null
  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {icon} {label}
        <span className="text-muted-foreground/60">{rows.length}</span>
      </h2>
      {/* Grid on the card, each row a subgrid: the name column flexes while the
          source and outcome columns share tracks across every row, so provenance
          and status line up into scannable columns down the list. */}
      <Card className="overflow-hidden p-0">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto]">
          {rows.map((row, i) => (
            <Fragment key={row.name}>
              <div
                className={cn(
                  'col-span-full grid grid-cols-subgrid items-center gap-x-3 px-4 py-3',
                  i > 0 && 'border-t border-border',
                )}
              >
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="font-mono text-sm text-foreground">{row.name}</span>
                  {row.detail && (
                    <span className="font-mono text-sm text-muted-foreground">{row.detail}</span>
                  )}
                  {row.badges.length > 0 && (
                    <span className="font-mono text-xs text-muted-foreground">
                      {row.badges.join('  ·  ')}
                    </span>
                  )}
                </div>
                {/* Wrapper cells keep source/status in their columns even when one
                    is absent (an empty cell still occupies its track), and push
                    the pill to the end of it, so both columns end on one edge
                    down the whole page however long a label happens to be. */}
                <div className="flex justify-end">
                  <SourcePill source={row.source} />
                </div>
                <div className="flex justify-end">
                  <OutcomeBadge outcome={row.outcome} />
                </div>
              </div>
              {row.body && (
                <pre className="col-span-full overflow-x-auto border-t border-border bg-muted/30 px-4 py-3 font-mono text-xs">
                  {row.language ? (
                    <code
                      className={`language-${row.language}`}
                      dangerouslySetInnerHTML={{ __html: highlightCode(row.body) }}
                    />
                  ) : (
                    row.body
                  )}
                </pre>
              )}
            </Fragment>
          ))}
        </div>
      </Card>
    </section>
  )
}

export function View() {
  const { data: state, isLoading } = useAgentState()

  const header = (
    <div className="mb-4 space-y-1">
      <h2 className="text-sm font-medium text-muted-foreground">desired state</h2>
      <p className="text-xs text-muted-foreground">
        the merged result of every profile matching this agent plus its manual apply, rendered with
        matched values. the agent reconverges to exactly this on a schedule, so nothing changes once
        it matches.
      </p>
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
              <p className="text-sm font-medium text-foreground">no desired state yet</p>
              <p className="text-sm text-muted-foreground">
                once a profile in your config repo matches this agent, its resources show up here.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  // Only truthy values become chips, so optional fields stay out of the way.
  const chips = (...values: (string | undefined)[]) => values.filter((v): v is string => !!v)

  const sourceOf = (id: string) => state.sources?.[id]
  const outcomeOf = (id: string) => state.outcomes?.[id]

  // The layers this state is composed from, for the "inherited from" overview:
  // each matching profile, the modules it includes, and whether a manual apply
  // contributed. Derived from the per-resource provenance.
  const profiles: Record<string, Set<string>> = {}
  let hasManual = false
  for (const source of Object.values(state.sources ?? {})) {
    if (source.origin === 'manual') {
      hasManual = true
      continue
    }
    const profile = source.profile_name ?? 'profile'
    profiles[profile] ??= new Set<string>()
    if (source.origin === 'module' && source.module_name) {
      profiles[profile].add(source.module_name)
    }
  }
  const profileEntries = Object.entries(profiles)

  // Per-outcome counts for the converge summary, most urgent first.
  const outcomeValues = Object.values(state.outcomes ?? {})
  const summary = (['failed', 'skipped', 'applied', 'unchanged'] as ResourceOutcome[])
    .map((outcome) => ({ outcome, count: outcomeValues.filter((v) => v === outcome).length }))
    .filter((entry) => entry.count > 0)

  return (
    <div>
      {header}

      <Card className="mb-6 gap-0 divide-y divide-border p-0">
        {(profileEntries.length > 0 || hasManual) && (
          <div className="space-y-2 px-4 py-3">
            <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              inherited from
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {profileEntries.map(([name, modules]) => (
                <div
                  key={name}
                  className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5"
                >
                  <Layers className="size-3.5 text-muted-foreground" />
                  <span className="text-sm font-medium">{name}</span>
                  {modules.size > 0 && (
                    <>
                      <span className="text-xs text-muted-foreground">includes</span>
                      {[...modules].map((module) => (
                        <span
                          key={module}
                          className="flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs"
                        >
                          <Puzzle className="size-3" />
                          {module}
                        </span>
                      ))}
                    </>
                  )}
                </div>
              ))}
              {hasManual && (
                <div className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5">
                  <Pencil className="size-3.5 text-muted-foreground" />
                  <span className="text-sm font-medium">manual apply</span>
                </div>
              )}
            </div>
          </div>
        )}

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
              <OutcomeBadge key={outcome} outcome={outcome} count={count} />
            ))}
          </div>
        </div>
      </Card>

      <div className="space-y-6">
        <RowSection
          icon={<FileText className="size-4" />}
          label="files"
          rows={state.files.map((f) => ({
            name: f.name,
            detail: f.path,
            source: sourceOf(`file.${f.name}`),
            outcome: outcomeOf(`file.${f.name}`),
            badges: chips([f.owner, f.group].filter(Boolean).join(':') || undefined, f.mode),
            body: f.content || undefined,
            language: 'conf',
          }))}
        />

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
            language: 'bash',
          }))}
        />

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

        <RowSection
          icon={<Clock className="size-4" />}
          label="crons"
          rows={state.crons.map((c) => ({
            name: c.name,
            source: sourceOf(`cron.${c.name}`),
            outcome: outcomeOf(`cron.${c.name}`),
            badges: chips(c.ensure, c.schedule, c.user),
            body: c.command,
            language: 'bash',
          }))}
        />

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

        <RowSection
          icon={<Archive className="size-4" />}
          label="archives"
          rows={state.archives.map((a) => ({
            name: a.name,
            detail: a.path,
            source: sourceOf(`archive.${a.name}`),
            outcome: outcomeOf(`archive.${a.name}`),
            badges: chips(),
            body: a.source,
          }))}
        />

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

        <RowSection
          icon={<FileText className="size-4" />}
          label="lines in file"
          rows={state.lines.map((l) => ({
            name: l.name,
            detail: l.path,
            source: sourceOf(`line_in_file.${l.name}`),
            outcome: outcomeOf(`line_in_file.${l.name}`),
            badges: chips(l.ensure),
            body: l.line,
            language: 'conf',
          }))}
        />

        <RowSection
          icon={<FileText className="size-4" />}
          label="blocks in file"
          rows={state.blocks.map((b) => ({
            name: b.name,
            detail: b.path,
            source: sourceOf(`block_in_file.${b.name}`),
            outcome: outcomeOf(`block_in_file.${b.name}`),
            badges: chips(b.ensure),
            body: b.block,
            language: 'conf',
          }))}
        />
      </div>
    </div>
  )
}
