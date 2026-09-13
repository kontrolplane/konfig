import { useMemo } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, FileBracesCorner, Layers, Server } from 'lucide-react'
import type { Include, Module, Profile } from '@/lib/api/types'
import { profilesQuery } from '@/features/profiles/queries'
import { modulesQuery } from '@/features/modules/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching, selectorSummary, summariseAgents } from '@/lib/selector'
import { includeIssues, mergeStack, type MergeLayer } from '@/features/profiles/profiles'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { SelectorCard } from '@/components/SelectorCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailCode,
  DetailColumns,
  DetailEmpty,
  DetailNotFound,
  DetailPage,
  DetailSection,
  DetailSkeleton,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { ConvergeNowButton } from '@/features/agents/components/ConvergeNowButton'
import { ProfileDryRunDialog } from '@/features/profiles/components/ProfileDryRunDialog'
import { DeclaredIn } from '@/components/DeclaredIn'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'

// One module a profile includes, with the args it passes and anything wrong with
// them. It links through to the module, so a profile reads top-down:
// profile -> module -> document.
//
// A divided row on the same 4/2.5 grid as every other card row on the page,
// tinted rather than ringed when something is wrong with the args: a ring would
// draw a box inside a card that is already one.
//
// Warning, not destructive. The same count is a `Badge variant="warning"` in the
// profiles list, and the two pages disagreeing made an unset parameter read as
// an outage here and as a nit one click away. An include issue is a config
// mistake worth fixing, not a host that is down.
// A single frozen empty array for the `?? []` fallbacks that feed a useMemo.
//
// A fresh `[]` is a new identity every render, so while a query is still
// pending - or has failed - the memo below recomputed on every pass, which is
// exactly the work it was added to avoid. Once the data lands the reference is
// the query's own and stays stable, so this only matters at the edges; it is
// one constant rather than a useMemo per fallback.
const NONE: never[] = []

function IncludeRow({
  include,
  module,
  modulesKnown,
}: {
  include: Include
  module?: Module
  // Whether the organisation's modules have loaded. Until they have, every
  // include would be flagged as naming a module that does not exist, so an
  // operator opening the page would see a wall of false typos.
  modulesKnown: boolean
}) {
  const args = Object.entries(include.args ?? {})
  const issues = modulesKnown ? includeIssues(include, module) : []

  const body = (
    <>
      <div className="flex items-center gap-3">
        <code className="min-w-0 truncate text-ui font-medium">{include.module}</code>
        {args.length === 0 && (
          <span className="ml-auto shrink-0 text-ui text-muted-foreground">no args</span>
        )}
        {module && (
          <ChevronRight
            aria-hidden
            className={cn(
              'size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground',
              args.length > 0 && 'ml-auto',
            )}
          />
        )}
      </div>
      {args.length > 0 && (
        <dl className="mt-1.5 grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1">
          {args.map(([k, v]) => (
            <div key={k} className="contents">
              <dt>
                <code className="text-ui text-muted-foreground">{k}</code>
              </dt>
              <dd className="min-w-0">
                <code className="break-words text-ui">{v}</code>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {issues.length > 0 && (
        <ul className="mt-1.5 space-y-1">
          {issues.map((issue) => (
            <li key={issue.detail} className="flex items-baseline gap-1.5 text-ui text-warning">
              <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
              <span>{issue.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )

  const className = cn('block px-4 py-2.5', issues.length > 0 && 'bg-warning/5')

  return (
    <li>
      {module ? (
        <Link
          to="/modules/$moduleId"
          params={{ moduleId: module.id }}
          className={cn(
            'focus-ring-inset group transition-colors',
            issues.length > 0 ? 'hover:bg-warning/10' : 'hover:bg-muted/40',
            className,
          )}
        >
          {body}
        </Link>
      ) : (
        <div className={className}>{body}</div>
      )}
    </li>
  )
}

// The includes as one card of rows, matching the other cards in this column.
//
// A `ul` rather than DetailCard's `dl`: the args under each module name are the
// term/definition pairs here, and DetailCard's own `dl` would have to hold them,
// which is a `dl` inside a `dl`.
function IncludesCard({
  includes,
  modules,
  modulesKnown,
}: {
  includes: Include[]
  modules: Map<string, Module>
  modulesKnown: boolean
}) {
  return (
    <Card className="gap-0 p-0">
      <ul className="divide-y divide-border">
        {includes.map((include, i) => (
          <IncludeRow
            key={`${include.module}-${i}`}
            include={include}
            module={modules.get(include.module)}
            modulesKnown={modulesKnown}
          />
        ))}
      </ul>
    </Card>
  )
}

// The modules this profile composes, and whether their args hold up.
//
// Each aside section reads the query it needs rather than being handed three
// `loading`/`failed` booleans from the page: the modules fetch has nothing to do
// with the fleet fetch, and threading both through one component meant a slow
// fleet blanked the includes card, which was already rendered and correct.
// React Query dedupes by key, so asking here costs nothing.
function IncludesSection({ profile }: { profile: Profile }) {
  const { data: modules, isError: modulesFailed } = useQuery(modulesQuery())
  const includes = profile.includes ?? []
  const byName = new Map((modules ?? NONE).map((m) => [m.name, m]))

  return (
    <DetailSection
      label="includes"
      action={
        // Say why the args are unchecked, rather than silently dropping the
        // issue markers an operator may have come here to read.
        modulesFailed && (
          <span className="text-right text-ui text-muted-foreground">
            modules unavailable, so args are unchecked
          </span>
        )
      }
    >
      {includes.length === 0 ? (
        <DetailEmpty>this profile includes no modules; its document stands alone.</DetailEmpty>
      ) : (
        <IncludesCard includes={includes} modules={byName} modulesKnown={modules != null} />
      )}
    </DetailSection>
  )
}

// The agents this profile converges on today.
function AppliesToSection({ profile }: { profile: Profile }) {
  const { data: agents, isSuccess: known, isError: fleetFailed } = useQuery(agentsQuery())
  const fleet = agents ?? NONE
  const matched = useMemo(() => agentsMatching(profile.selector, fleet), [profile, fleet])

  return (
    <DetailSection
      label="applies to"
      action={
        known && (
          <span className="text-ui tabular-nums text-muted-foreground">
            {matched.length} of {fleet.length}
          </span>
        )
      }
    >
      {fleetFailed ? (
        <DetailEmpty>
          could not load the fleet, so the agents this applies to are unknown.
        </DetailEmpty>
      ) : !known ? (
        /* A card of placeholder rows rather than a one-line paragraph: the list
           that lands here is N rows tall, so a sentence in its place moved the
           merge order and the created/updated line down the page the moment the
           fleet arrived. */
        <Card className="gap-0 p-0">
          <div className="divide-y divide-border">
            {[0, 1, 2].map((i) => (
              <div key={i} className="px-4 py-2.5">
                <Skeleton className="h-5 w-40" />
              </div>
            ))}
          </div>
        </Card>
      ) : matched.length === 0 ? (
        <DetailEmpty>
          no agent matches this selector, so this profile converges nowhere today.
        </DetailEmpty>
      ) : (
        /* A plain Card with a `ul`, not DetailCard: DetailCard renders a `dl`,
           which only admits dt/dd, and this section is a column of anchors - the
           same fix the agent detail page's configuration card already carries. */
        <Card className="gap-0 p-0">
          <ul className="divide-y divide-border">
            {matched.map((agent) => (
              <li key={agent.id}>
                <Link
                  to="/agents/$agentId"
                  params={{ agentId: agent.id }}
                  className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                >
                  <span className="min-w-0 truncate font-medium">{agent.name}</span>
                  <ChevronRight
                    aria-hidden
                    className="ml-auto size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                  />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </DetailSection>
  )
}

// A layer's clashing resources in words, capped so one row cannot swallow the
// card: the first two by name, then a count.
function summariseResources(resources: string[]): string {
  if (resources.length <= 2) return resources.join(' and ')
  return `${resources.slice(0, 2).join(', ')} and ${resources.length - 2} more`
}

// What a layer means for this profile, in one line: where it sits relative to
// this one, why it sits there when the priorities are equal, and which resource
// the position actually decides.
//
// This card used to be a numbered list and nothing else. "1" reads as
// first/strongest, so the page drew the stack and left the operator to guess
// which end of it wins; equal priorities were ordered for a reason
// (layering.ts's name tie-break) the page never mentioned; and no row ever named
// a resource, so "who wins" was never about anything. The values detail page has
// answered all three for keys since it was written.
function layerNote(layer: MergeLayer): string | null {
  if (layer.current) return null

  const parts = [layer.after ? 'applied after this profile' : 'applied before this profile']
  if (layer.tie) parts.push('same priority, decided by name')
  if (layer.clashes.length > 0) {
    parts.push(
      layer.after
        ? `overrides ${summariseResources(layer.clashes)}`
        : `this profile overrides its ${summariseResources(layer.clashes)}`,
    )
  }

  return parts.join(' · ')
}

// Where this profile sits in the stack applied to the agents it matches: every
// profile that shares an agent with it, in the order the controlplane applies
// them. Later layers overwrite a resource an earlier one declares, so the
// position is what decides who wins.
// A layer covering only some of this profile's agents is not part of one shared
// stack, so the row names where it actually applies. That "on <agents>" note
// goes on its own line: in a column this narrow it would otherwise squeeze the
// profile's name out of the row entirely.
function MergeOrder({ stack, matched }: { stack: MergeLayer[]; matched: number }) {
  return (
    <>
      {/* The legend the numbers do not carry. */}
      <p className="text-ui text-muted-foreground">
        applied top to bottom: the last profile to declare a resource wins, and equal priorities are
        applied in name order.
      </p>

      {/* An `ol`, because the order is the meaning - and a plain Card, because
          DetailCard's `dl` admits only dt/dd and these rows are links. */}
      <Card className="gap-0 p-0">
        <ol className="divide-y divide-border">
          {stack.map((layer, i) => {
            const note = layerNote(layer)
            const partial = !layer.current && layer.shared.length < matched
            const row = (
              <>
                <div className="flex items-center gap-3">
                  <span className="w-4 shrink-0 text-ui tabular-nums text-muted-foreground">
                    {i + 1}
                  </span>
                  <span className={cn('min-w-0 flex-1 truncate', layer.current && 'font-medium')}>
                    {layer.profile.name}
                  </span>
                  <Badge variant="secondary" className="shrink-0 font-normal tabular-nums">
                    priority {layer.profile.priority}
                  </Badge>
                  {layer.current ? (
                    <span className="shrink-0 text-ui text-muted-foreground">this profile</span>
                  ) : (
                    <ChevronRight
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                    />
                  )}
                </div>
                {note && <p className="mt-0.5 pl-7 text-ui text-muted-foreground/70">{note}</p>}
                {partial && (
                  <p className="mt-0.5 truncate pl-7 text-ui text-muted-foreground/70">
                    on {summariseAgents(layer.shared)}
                  </p>
                )}
              </>
            )

            return (
              <li key={layer.profile.id}>
                {layer.current ? (
                  <div className="bg-muted/40 px-4 py-2.5 text-sm">{row}</div>
                ) : (
                  <Link
                    to="/profiles/$profileId"
                    params={{ profileId: layer.profile.id }}
                    className="focus-ring-inset group block px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                  >
                    {row}
                  </Link>
                )}
              </li>
            )
          })}
        </ol>
      </Card>
    </>
  )
}

// The layer stack, once the fleet is known and this profile actually reaches an
// agent.
//
// Hidden rather than empty when it matches none: the "applies to" card directly
// above already says "this profile converges nowhere today", and a second card
// under a heading promising an order it cannot show said the same thing twice.
function MergeOrderSection({ profile }: { profile: Profile }) {
  const { data: profiles } = useQuery(profilesQuery())
  const { data: agents, isSuccess: known } = useQuery(agentsQuery())
  const all = profiles ?? NONE
  const fleet = agents ?? NONE

  const matched = useMemo(() => agentsMatching(profile.selector, fleet), [profile, fleet])
  // mergeStack walks every profile x the matched fleet and reads two documents
  // per row; the fleet query polls every ten seconds, so without this it was
  // rebuilt on every poll to produce the answer it had just produced.
  const stack = useMemo(() => mergeStack(profile, all, fleet), [profile, all, fleet])

  if (!known || matched.length === 0) return null

  return (
    <DetailSection label="applied in this order">
      <MergeOrder stack={stack} matched={matched.length} />
    </DetailSection>
  )
}

// This profile's own place in the configuration model: the facts that select it,
// the profile, what it renders with, and where that lands. The same chain the
// profiles list draws generically, with this profile's values in it.
function stages(profile: Profile, includes: number, matched: number, known: boolean): FlowStage[] {
  return [
    { label: selectorSummary(profile.selector), hint: 'facts', icon: Server },
    { label: profile.name, hint: `priority ${profile.priority}`, icon: Layers, subject: true },
    includes > 0
      ? {
          label: `its document + ${includes} module${includes === 1 ? '' : 's'}`,
          icon: FileBracesCorner,
          to: '/modules',
        }
      : { label: 'its document', hint: 'no modules included', icon: FileBracesCorner },
    {
      label: known ? `${matched} agent${matched === 1 ? '' : 's'}` : 'matching agents',
      hint: 'converge',
      icon: Server,
    },
  ]
}

function ProfileDetail({ profile }: { profile: Profile }) {
  const { data: agents, isSuccess: known } = useQuery(agentsQuery())
  const includes = profile.includes ?? []
  const matched = agentsMatching(profile.selector, agents ?? [])

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(profile, includes.length, matched.length, known)} docs="targeting">
        <p>
          the document below renders per agent with that agent&apos;s facts, the{' '}
          <Link to="/values" className="prose-link">
            values
          </Link>{' '}
          matching it as <code className="text-ui">value.&lt;key&gt;</code>, and a{' '}
          <code className="text-ui">params.&lt;name&gt;</code> map per included{' '}
          <Link to="/modules" className="prose-link">
            module
          </Link>
          . every profile matching the same agent is then merged in priority order, which is what
          decides who wins a resource two of them declare.
        </p>
      </FlowPanel>

      <DetailColumns
        aside={
          <>
            <DetailSection label="targets">
              <SelectorCard selector={profile.selector} subject="this profile" />
            </DetailSection>

            <IncludesSection profile={profile} />
            <AppliesToSection profile={profile} />
            <MergeOrderSection profile={profile} />

            <p className="text-ui text-muted-foreground">
              created <DateTooltip date={profile.created_at} /> &middot; updated{' '}
              <DateTooltip date={profile.updated_at} />
            </p>
          </>
        }
      >
        <DetailSection label="document">
          {profile.document ? (
            <DetailCode>{profile.document}</DetailCode>
          ) : (
            <DetailEmpty>
              no document: this profile only composes the modules it includes.
            </DetailEmpty>
          )}
          {/* Where to change it. Without this the page shows a document with no
              edit affordance and no explanation, which reads as something
              missing rather than as the design. */}
          <DeclaredIn path={profile.document_path} />
        </DetailSection>
      </DetailColumns>
    </div>
  )
}

// The fleet's facts make "applies to" and the layer order concrete rather than
// theoretical; the matcher mirrors pkg/targeting (see lib/selector.ts).
//
// An unreachable controlplane is not a deleted profile: the not-found card
// would blame the git source for a fetch that never landed.
export function View() {
  const { profileId } = useParams({ strict: false })
  const { data: profiles, isPending, isError } = useQuery(profilesQuery())
  const { data: modules } = useQuery(modulesQuery())
  const { data: agents, isSuccess: fleetKnown } = useQuery(agentsQuery())
  const profile = profiles?.find((p) => p.id === profileId)

  if (isPending) return <DetailSkeleton />
  if (isError)
    return (
      <DetailPage backTo="/profiles" backLabel="profiles" title="profile unavailable">
        <DetailEmpty>
          could not load profiles from the controlplane, so this profile cannot be shown.
        </DetailEmpty>
      </DetailPage>
    )
  if (!profile)
    return (
      <DetailNotFound backTo="/profiles" backLabel="profiles">
        profile not found
      </DetailNotFound>
    )

  const includes = profile.includes ?? []
  const matched = agentsMatching(profile.selector, agents ?? [])
  const issues = includes.reduce(
    (total, include) =>
      total +
      includeIssues(
        include,
        (modules ?? []).find((m) => m.name === include.module),
      ).length,
    0,
  )

  return (
    <DetailPage
      backTo="/profiles"
      backLabel="profiles"
      // data-verbatim: the chrome rule lowercases every h1, which is right for
      // the words the console wrote and wrong for a name somebody else chose - a
      // profile called `Web-Prod` read as `web-prod` here while the list row one
      // click away showed it as declared.
      title={<span data-verbatim>{profile.name}</span>}
      badges={<Badge variant="secondary">priority {profile.priority}</Badge>}
      // Converging a profile applies what git already declares to every agent it
      // matches, so it writes no configuration and does not reopen the authoring
      // path the read-only rule closed.
      actions={
        <>
          {/* Preview then apply, in that order and in one place. */}
          <ProfileDryRunDialog profileId={profile.id} name={profile.name} />
          <ConvergeNowButton profileId={profile.id} label={profile.name} count={matched.length} />
        </>
      }
      meta={[
        <code className="min-w-0 break-words text-ui">{selectorSummary(profile.selector)}</code>,
        `${includes.length} module${includes.length === 1 ? '' : 's'}`,
        fleetKnown && `${matched.length} agent${matched.length === 1 ? '' : 's'}`,
        // The same badge the list uses for the same count: this was a bare
        // coloured string here and a warning badge one page away, so one number
        // carried two severities depending on where it was read.
        modules != null && issues > 0 && (
          <Badge variant="warning" className="font-normal">
            <AlertTriangle aria-hidden />
            {issues} include {issues === 1 ? 'issue' : 'issues'}
          </Badge>
        ),
        <>
          updated <DateTooltip date={profile.updated_at} />
        </>,
      ]}
    >
      <ProfileDetail profile={profile} />
    </DetailPage>
  )
}
