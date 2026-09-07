import {
  AlertTriangle,
  CircleCheck,
  CircleDot,
  CircleMinus,
  CircleSlash,
  CircleX,
  ChevronRight,
  FileText,
  GitCommitHorizontal,
  Layers,
  type LucideIcon,
  Pencil,
  Puzzle,
} from 'lucide-react'
import { type ComponentProps, type ReactNode, useMemo } from 'react'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { DateTooltip } from '@/components/DateTooltip'
import { EmptyState } from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { labelClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import type {
  DesiredState,
  OrphanedResource,
  ResourceOutcome,
  ResourceSource,
} from '@/lib/api/types'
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
    // HintTooltip rather than a focusable Badge: a `tabIndex` span has no role,
    // so the tab stop announced the module name and nothing about why it is a
    // tab stop, and the hint was lost entirely with tooltips switched off.
    return (
      <HintTooltip
        underline={false}
        hint={
          <>
            module, included by profile <span className="font-medium">{source.profile_name}</span>
          </>
        }
      >
        <Badge variant="outline" className="font-normal">
          <Puzzle aria-hidden />
          {source.module_name}
        </Badge>
      </HintTooltip>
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
// Collapsed by default, because a body is a whole rendered config file and a
// host with a dozen managed files rendered a page metres long: the list of what
// this agent holds - which is what the tab is for - could not be scanned without
// scrolling through the contents of every file in it. The line count is on the
// summary so the size of what is behind it is known before opening.
//
// A native `details` rather than a Collapsible: it is a real disclosure for
// assistive tech and the keyboard without any state, and browser find-in-page
// can still reach a closed body in the browsers that support it.
function RowBody({ body, language }: { body: string; language?: CodeLanguage }) {
  const html = useMemo(() => (language ? highlightCode(body) : ''), [body, language])
  const lines = useMemo(() => body.split('\n').length, [body])

  return (
    <details className="group col-span-full border-t border-border bg-muted/30">
      <summary className="focus-ring flex cursor-pointer list-none items-center gap-1.5 px-4 py-2 text-ui text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        {lines} {lines === 1 ? 'line' : 'lines'}
      </summary>
      <pre className="overflow-x-auto px-4 pb-3 font-mono text-ui">
        {language ? (
          <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          body
        )}
      </pre>
    </details>
  )
}

function RowSection({ icon: Icon, label, rows }: Section) {
  if (rows.length === 0) return null
  return (
    <section className="space-y-3">
      <h3 className={cn(labelClass, 'flex items-center gap-2')}>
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
                    <span className="break-words font-mono text-ui text-muted-foreground">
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
//
// The block inside was a third design for this - a p-3 circle around a size-6
// icon, against the size-10/size-5 one every list page renders - so the same
// state was two shapes depending on which tab an operator was standing on. It
// is the shared EmptyState now, and `tone` is what keeps a failed fetch from
// reading as an agent with nothing applied.
function Notice({
  icon,
  title,
  tone,
  children,
}: {
  icon: LucideIcon
  title: string
  tone?: 'default' | 'error'
  children: ReactNode
}) {
  return (
    <Card className="py-16">
      <EmptyState icon={icon} title={title} hint={children} tone={tone} />
    </Card>
  )
}

// What the host still holds that nothing declares any more.
//
// The one thing a declarative tool could not previously say. Deleting a resource
// from the config repo stopped dispatching it and left it on the host, so the
// repository said what should exist and never what should not. Rendered as its
// own card rather than a row in the list above, because these resources are not
// part of the desired state - they are what is left over from an older one.
//
// It says nothing about deleting them, and that is deliberate: a resource kind
// has no universal inverse (a command cannot be un-run, stopping a service is a
// different intent from ceasing to manage it), so the decision stays with the
// operator and this only makes it visible.
function Orphans({ orphans }: { orphans: OrphanedResource[] }) {
  if (orphans.length === 0) return null

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <CircleMinus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="text-sm font-medium">no longer declared</h2>
        <Badge variant="secondary" className="tabular-nums">
          {orphans.length}
        </Badge>
        <p className="ml-auto hidden text-ui text-muted-foreground sm:block">
          still on this host; nothing in the config repo asks for them
        </p>
      </div>
      <ul className="divide-y divide-border">
        {orphans.map((orphan) => (
          <li key={orphan.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
            <Badge variant="secondary" className="font-mono font-normal">
              {orphan.kind}
            </Badge>
            <code className="min-w-0 truncate text-ui">{orphan.id}</code>
            {orphan.orphaned_at && (
              <span className="ml-auto whitespace-nowrap text-ui text-muted-foreground">
                undeclared since <DateTooltip date={orphan.orphaned_at} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )
}

// Which commit this host is actually at.
//
// Two shas, both from the same response: the one the host's last successful
// converge was rendered from, and the one the organisation has synced now. A
// host that has never reported one says so rather than reading as either synced
// or behind - the same rule the patch page follows for a host that has not
// reported a posture.
function SyncedAt({ state }: { state: DesiredState }) {
  const converged = state.converged_sha
  const source = state.source_sha

  if (!converged) {
    return <span className="text-ui text-muted-foreground">no commit reported</span>
  }

  const behind = Boolean(source) && source !== converged

  return (
    <span className="inline-flex items-center gap-1.5 text-ui text-muted-foreground">
      <GitCommitHorizontal aria-hidden className="size-3.5 shrink-0" />
      converged at <code className="text-ui text-foreground">{converged.slice(0, 7)}</code>
      {/* Through the console's own tooltip, like SourcePill three components up:
          the native `title` this replaces was mouse-only, unreachable by
          keyboard, and the one hint on the tab that ignored the
          disable-tooltips preference. */}
      {behind && (
        <HintTooltip underline={false} hint={`the source is at ${source}`}>
          <Badge variant="warning">behind {source?.slice(0, 7)}</Badge>
        </HintTooltip>
      )}
    </span>
  )
}

// View shows the desired state one agent converges to.
//
// A failed fetch must not read as "nothing applied": an operator checking
// whether a profile reached this agent would draw the opposite conclusion, and a
// poll that fails while a state is already on screen keeps showing it. The empty
// state is shown both when the agent has no state at all and when every resource
// kind came back empty, because to an operator those are the same answer.
// Orphans are rendered before those emptiness checks rather than after: a host
// whose entire desired state was removed renders as "no desired state yet", and
// that is exactly the host whose leftovers an operator needs to see.
//
// The document is read into sections of resources and then decorated with the
// provenance and converge outcome the agent reports per resource id. The reading
// itself is shared with the payload view, so a dispatched state and the state
// this page shows can never describe the same resource differently. The layers
// it is composed from - each matching profile, the modules it includes, and
// whether a manual apply contributed - are derived from that per-resource
// provenance for the "inherited from" overview, and the converge summary's
// per-outcome counts are ordered most urgent first.
export function View() {
  const { data: state, isLoading, isError } = useAgentState()

  const header = (
    // The house section label, which is what every other heading on this tab
    // uses. As `text-sm font-medium` it was styled *less* prominently than the
    // subsection headings nested under it, so the page's outline read upside
    // down; the description was a size below the console's body text for no
    // reason of its own.
    <div className="mb-4 space-y-1">
      <h2 className={labelClass}>desired state</h2>
      <p className="text-ui text-muted-foreground">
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

  if (isError && !state) {
    return (
      <div>
        {header}
        <Notice tone="error" icon={AlertTriangle} title="could not load the desired state">
          the request to the control plane failed. refresh from the header to try again.
        </Notice>
      </div>
    )
  }

  const empty = (
    <div>
      {header}
      <Notice icon={FileText} title="no desired state yet">
        once a profile in your config repo matches this agent, its resources show up here.
      </Notice>
    </div>
  )

  if (!state) return empty

  const orphans = state.orphans ?? []
  const nothingDeclared = (
    <div>
      {header}
      <Notice icon={FileText} title="no desired state yet">
        once a profile in your config repo matches this agent, its resources show up here.
      </Notice>
      <div className="mt-6">
        <Orphans orphans={orphans} />
      </div>
    </div>
  )

  const sections: Section[] = buildStateSections(state).map((s) => ({
    ...s,
    rows: s.rows.map((row) => ({
      ...row,
      source: state.sources?.[row.id],
      outcome: state.outcomes?.[row.id],
    })),
  }))

  if (sections.every((s) => s.rows.length === 0))
    return orphans.length > 0 ? nothingDeclared : empty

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
            <h3 className={labelClass}>inherited from</h3>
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
                      <span className="text-ui text-muted-foreground">includes</span>
                      {[...modules].map((module) => (
                        <span
                          key={module}
                          className="flex min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-ui"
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
            <span className="text-ui text-muted-foreground">
              last converged <DateTooltip date={state.converged_at} className="text-foreground" />
            </span>
          ) : (
            <span className="text-ui text-muted-foreground">not converged yet</span>
          )}
          <span className="text-muted-foreground/40">&middot;</span>
          <SyncedAt state={state} />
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
        <Orphans orphans={orphans} />
      </div>
    </div>
  )
}
