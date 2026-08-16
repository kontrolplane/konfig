import {
  AlertTriangle,
  CircleCheck,
  CircleDot,
  CircleSlash,
  CircleX,
  FileText,
  Layers,
  type LucideIcon,
  Pencil,
  Puzzle,
} from 'lucide-react'
import { type ComponentProps, type ReactNode, useMemo } from 'react'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DateTooltip } from '@/components/DateTooltip'
import { cn } from '@/lib/utils'
import type { ResourceOutcome, ResourceSource } from '@/lib/api/types'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'
import { buildStateSections, type StateRow } from '@/features/agents/state'
import { useAgentState } from '../agent'

// A resource row (src/lib/state.ts reads those off the document) with what this
// page adds to it: the layer it was inherited from, and the outcome of the last
// converge. The payload view renders the same rows without either, which is the
// whole difference between the two.
type Row = StateRow & {
  source?: ResourceSource
  outcome?: ResourceOutcome
}

// One resource-kind list on the page, ready to render.
interface Section {
  icon: LucideIcon
  label: string
  rows: Row[]
}

type BadgeVariant = ComponentProps<typeof Badge>['variant']

// How each converge outcome is labelled and badged. "managed" is the wire value
// "unchanged": the resource was already in its desired state, the healthy steady
// state, so it takes the success variant. "applied" is a change made this run, so
// it reads as activity rather than health; failures and skips take error and
// warning. Going through the Badge variants keeps the tints tracking the theme.
const OUTCOME: Record<ResourceOutcome, { label: string; variant: BadgeVariant; Icon: LucideIcon }> =
  {
    unchanged: { label: 'managed', variant: 'success', Icon: CircleCheck },
    applied: { label: 'applied', variant: 'info', Icon: CircleDot },
    failed: { label: 'failed', variant: 'error', Icon: CircleX },
    skipped: { label: 'skipped', variant: 'warning', Icon: CircleSlash },
  }

// A badge for a resource's converge outcome. With a count it reads "3 managed"
// for the header summary; without, just the label.
function OutcomeBadge({ outcome, count }: { outcome?: ResourceOutcome; count?: number }) {
  if (!outcome) return null
  const { label, variant, Icon } = OUTCOME[outcome]
  return (
    <Badge variant={variant} className={count !== undefined ? 'tabular-nums' : undefined}>
      <Icon aria-hidden />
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
          <Badge variant="outline" className="font-normal" tabIndex={0}>
            <Puzzle aria-hidden />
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
      <Badge variant="outline" className="font-normal">
        <Layers aria-hidden />
        {source.profile_name}
      </Badge>
    )
  }

  return (
    <Badge variant="outline" className="font-normal">
      <Pencil aria-hidden />
      manual
    </Badge>
  )
}

// A row's code body. Its own component so the tokeniser runs once per body
// rather than on every render: the state query polls while the tab is open, and
// a file resource's body is a whole rendered config file.
function RowBody({ body, language }: { body: string; language?: CodeLanguage }) {
  const html = useMemo(() => (language ? highlightCode(body) : ''), [body, language])

  return (
    <pre className="col-span-full overflow-x-auto border-t border-border bg-muted/30 px-4 py-3 font-mono text-xs">
      {language ? (
        <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        body
      )}
    </pre>
  )
}

function RowSection({ icon: Icon, label, rows }: Section) {
  if (rows.length === 0) return null
  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        <Icon aria-hidden className="size-4" /> {label}
        <span className="tabular-nums text-muted-foreground/60">{rows.length}</span>
      </h3>
      {/* Grid on the card, each row a subgrid: the name column flexes while the
          source and outcome columns share tracks across every row, so provenance
          and status line up into scannable columns down the list. */}
      <Card className="overflow-hidden p-0">
        <ul className="grid grid-cols-[minmax(0,1fr)_auto_auto]">
          {rows.map((row, i) => (
            <li
              key={row.id}
              className={cn(
                'col-span-full grid grid-cols-subgrid',
                i > 0 && 'border-t border-border',
              )}
            >
              <div className="col-span-full grid grid-cols-subgrid items-center gap-x-3 px-4 py-3">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                  {/* A resource name or rendered path can be arbitrarily long
                      (a templated path under a deep prefix), and must wrap here
                      rather than scroll the page. */}
                  <span className="break-all font-mono text-sm text-foreground">{row.name}</span>
                  {row.detail && (
                    <span className="break-all font-mono text-sm text-muted-foreground">
                      {row.detail}
                    </span>
                  )}
                  {row.badges.length > 0 && (
                    <span className="break-words font-mono text-xs text-muted-foreground">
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
              {row.body && <RowBody body={row.body} language={row.language} />}
            </li>
          ))}
        </ul>
      </Card>
    </section>
  )
}

// The whole-card message the tab shows when it has no state to lay out: none
// applied yet, or a fetch that failed.
function Notice({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon
  title: string
  children: ReactNode
}) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
        <div className="rounded-full bg-muted p-3 text-muted-foreground">
          <Icon aria-hidden className="size-6" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">{title}</p>
          <p className="text-sm text-muted-foreground">{children}</p>
        </div>
      </CardContent>
    </Card>
  )
}

export function View() {
  const { data: state, isLoading, isError } = useAgentState()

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

  // A failed fetch must not read as "nothing applied": an operator checking
  // whether a profile reached this agent would draw the opposite conclusion. A
  // poll that fails while a state is already on screen keeps showing it.
  if (isError && !state) {
    return (
      <div>
        {header}
        <Notice icon={AlertTriangle} title="could not load the desired state">
          the request to the control plane failed. refresh from the header to try again.
        </Notice>
      </div>
    )
  }

  // Shown both when the agent has no state at all and when every resource kind
  // came back empty: to an operator those are the same answer.
  const empty = (
    <div>
      {header}
      <Notice icon={FileText} title="no desired state yet">
        once a profile in your config repo matches this agent, its resources show up here.
      </Notice>
    </div>
  )

  if (!state) return empty

  // The document as sections of resources, then decorated with the provenance and
  // converge outcome the agent reports per resource id. The reading itself is
  // shared with the payload view, so a dispatched state and the state this page
  // shows can never describe the same resource differently.
  const sections: Section[] = buildStateSections(state).map((s) => ({
    ...s,
    rows: s.rows.map((row) => ({
      ...row,
      source: state.sources?.[row.id],
      outcome: state.outcomes?.[row.id],
    })),
  }))

  if (sections.every((s) => s.rows.length === 0)) return empty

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
            <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
              inherited from
            </h3>
            <ul className="flex flex-wrap items-center gap-2">
              {profileEntries.map(([name, modules]) => (
                <li
                  key={name}
                  className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5"
                >
                  <Layers aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="break-all text-sm font-medium">{name}</span>
                  {modules.size > 0 && (
                    <>
                      <span className="text-xs text-muted-foreground">includes</span>
                      {[...modules].map((module) => (
                        <span
                          key={module}
                          className="flex min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs"
                        >
                          <Puzzle aria-hidden className="size-3 shrink-0" />
                          <span className="break-all">{module}</span>
                        </span>
                      ))}
                    </>
                  )}
                </li>
              ))}
              {hasManual && (
                <li className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5">
                  <Pencil aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="text-sm font-medium">manual apply</span>
                </li>
              )}
            </ul>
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
        {sections.map(({ icon, label, rows }) => (
          <RowSection key={label} icon={icon} label={label} rows={rows} />
        ))}
      </div>
    </div>
  )
}
