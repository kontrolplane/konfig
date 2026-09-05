import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, FileBracesCorner, Layers, Server } from 'lucide-react'
import type { Agent, Include, Module, Profile } from '@/lib/api/types'
import { profilesQuery } from '@/features/profiles/queries'
import { modulesQuery } from '@/features/modules/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching, selectorSummary, summariseAgents } from '@/lib/selector'
import { layerOrder } from '@/features/profiles/layering'
import { includeIssues } from '@/features/profiles/profiles'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { SelectorCard } from '@/components/SelectorCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailCard,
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

// One module a profile includes, with the args it passes and anything wrong with
// them. It links through to the module, so a profile reads top-down:
// profile -> module -> document.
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
        <code className="min-w-0 truncate text-xs font-medium">{include.module}</code>
        {args.length === 0 && (
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">no args</span>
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
                <code className="text-xs text-muted-foreground">{k}</code>
              </dt>
              <dd className="min-w-0">
                <code className="break-words text-xs">{v}</code>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {issues.length > 0 && (
        <ul className="mt-1.5 space-y-1">
          {issues.map((issue) => (
            <li key={issue.detail} className="flex items-baseline gap-1.5 text-xs text-destructive">
              <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
              <span>{issue.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )

  // A divided row on the same 4/2.5 grid as every other card row on the page,
  // tinted rather than ringed when something is wrong with the args: a ring
  // would draw a box inside a card that is already one.
  const className = cn('block px-4 py-2.5', issues.length > 0 && 'bg-destructive/5')

  return (
    <li>
      {module ? (
        <Link
          to="/modules/$moduleId"
          params={{ moduleId: module.id }}
          className={cn(
            'group outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
            issues.length > 0 ? 'hover:bg-destructive/10' : 'hover:bg-muted/40',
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

// Where this profile sits in the stack applied to the agents it matches: every
// profile that shares an agent with it, in the order the controlplane applies
// them. Later layers overwrite a resource an earlier one declares, so the
// position is what decides who wins.
function MergeOrder({
  profile,
  all,
  agents,
}: {
  profile: Profile
  all: Profile[]
  agents: Agent[]
}) {
  const mine = agentsMatching(profile.selector, agents)
  const overlapping = all
    .map((other) => ({ other, shared: agentsMatching(other.selector, mine) }))
    .filter(({ other, shared }) => other.id === profile.id || shared.length > 0)
    .sort((a, b) => layerOrder(a.other, b.other))

  if (mine.length === 0) {
    return (
      <DetailEmpty>
        nothing to order: this profile matches no agent, so it is never applied.
      </DetailEmpty>
    )
  }

  return (
    <DetailCard>
      {overlapping.map(({ other, shared }, i) => {
        const current = other.id === profile.id
        // A layer covering only some of this profile's agents is not part of one
        // shared stack, so name where it actually applies.
        const partial = !current && shared.length < mine.length
        // The "on <agents>" note goes on its own line: in a column this narrow it
        // would otherwise squeeze the profile's name out of the row entirely.
        const row = (
          <>
            <div className="flex items-center gap-3">
              <span className="w-4 shrink-0 text-xs tabular-nums text-muted-foreground">
                {i + 1}
              </span>
              <span className={cn('min-w-0 flex-1 truncate', current && 'font-medium')}>
                {other.name}
              </span>
              <Badge variant="secondary" className="shrink-0 font-normal tabular-nums">
                priority {other.priority}
              </Badge>
              {current ? (
                <span className="shrink-0 text-xs text-muted-foreground">this profile</span>
              ) : (
                <ChevronRight
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                />
              )}
            </div>
            {partial && (
              <p className="mt-0.5 truncate pl-7 text-xs text-muted-foreground/70">
                on {summariseAgents(shared)}
              </p>
            )}
          </>
        )

        return current ? (
          <div key={other.id} className="bg-muted/40 px-4 py-2.5 text-sm">
            {row}
          </div>
        ) : (
          <Link
            key={other.id}
            to="/profiles/$profileId"
            params={{ profileId: other.id }}
            className="group block px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {row}
          </Link>
        )
      })}
    </DetailCard>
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

function ProfileDetail({
  profile,
  all,
  modules,
  modulesFailed,
  agents,
  known,
  fleetFailed,
}: {
  profile: Profile
  all: Profile[]
  modules?: Module[]
  modulesFailed: boolean
  agents: Agent[]
  known: boolean
  fleetFailed: boolean
}) {
  const includes = profile.includes ?? []
  const byName = new Map((modules ?? []).map((m) => [m.name, m]))
  const matched = agentsMatching(profile.selector, agents)

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(profile, includes.length, matched.length, known)}>
        <p>
          the document below renders per agent with that agent&apos;s facts, the{' '}
          <Link to="/values" className="underline underline-offset-4 hover:text-foreground">
            values
          </Link>{' '}
          matching it as <code className="text-xs">value.&lt;key&gt;</code>, and a{' '}
          <code className="text-xs">params.&lt;name&gt;</code> map per included{' '}
          <Link to="/modules" className="underline underline-offset-4 hover:text-foreground">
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

            <DetailSection
              label="includes"
              action={
                // Say why the args are unchecked, rather than silently dropping
                // the issue markers an operator may have come here to read.
                modulesFailed && (
                  <span className="text-right text-xs text-muted-foreground">
                    modules unavailable, so args are unchecked
                  </span>
                )
              }
            >
              {includes.length === 0 ? (
                <DetailEmpty>
                  this profile includes no modules; its document stands alone.
                </DetailEmpty>
              ) : (
                <IncludesCard includes={includes} modules={byName} modulesKnown={modules != null} />
              )}
            </DetailSection>

            <DetailSection
              label="applies to"
              action={
                known && (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {matched.length} of {agents.length}
                  </span>
                )
              }
            >
              {!known ? (
                <DetailEmpty>
                  {fleetFailed
                    ? 'could not load the fleet, so the agents this applies to are unknown.'
                    : 'loading the fleet to work out which agents this applies to…'}
                </DetailEmpty>
              ) : matched.length === 0 ? (
                <DetailEmpty>
                  no agent matches this selector, so this profile converges nowhere today.
                </DetailEmpty>
              ) : (
                <DetailCard>
                  {matched.map((agent) => (
                    <Link
                      key={agent.id}
                      to="/agents/$agentId"
                      params={{ agentId: agent.id }}
                      className="group flex items-center gap-3 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="min-w-0 truncate font-medium">{agent.name}</span>
                      <ChevronRight
                        aria-hidden
                        className="ml-auto size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                      />
                    </Link>
                  ))}
                </DetailCard>
              )}
            </DetailSection>

            {known && (
              <DetailSection label="applied in this order">
                <MergeOrder profile={profile} all={all} agents={agents} />
              </DetailSection>
            )}

            <p className="text-xs text-muted-foreground">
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

export function View() {
  const { profileId } = useParams({ strict: false })
  const { data: profiles, isPending, isError } = useQuery(profilesQuery())
  const { data: modules, isError: modulesFailed } = useQuery(modulesQuery())
  // The fleet's facts make "applies to" and the layer order concrete rather than
  // theoretical; the matcher mirrors pkg/targeting (see lib/selector.ts).
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())
  const profile = profiles?.find((p) => p.id === profileId)

  if (isPending) return <DetailSkeleton />
  // An unreachable controlplane is not a deleted profile: the not-found card
  // would blame the git source for a fetch that never landed.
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
      title={profile.name}
      badges={<Badge variant="secondary">priority {profile.priority}</Badge>}
      // Converging a profile applies what git already declares to every agent it
      // matches, so it writes no configuration and does not reopen the authoring
      // path the read-only rule closed.
      actions={
        <>
          {/* Preview then apply, in that order and in one place. */}
          <ProfileDryRunDialog profileId={profile.id} name={profile.name} />
          <ConvergeNowButton profileId={profile.id} label={profile.name} />
        </>
      }
      meta={[
        <code className="min-w-0 break-words text-xs">{selectorSummary(profile.selector)}</code>,
        `${includes.length} module${includes.length === 1 ? '' : 's'}`,
        fleetKnown && `${matched.length} agent${matched.length === 1 ? '' : 's'}`,
        modules != null && issues > 0 && (
          <span className="inline-flex items-center gap-1.5 text-destructive">
            <AlertTriangle aria-hidden className="size-3 shrink-0" />
            {issues} include {issues === 1 ? 'issue' : 'issues'}
          </span>
        ),
        <>
          updated <DateTooltip date={profile.updated_at} />
        </>,
      ]}
    >
      <ProfileDetail
        profile={profile}
        all={profiles ?? []}
        modules={modules}
        modulesFailed={modulesFailed}
        agents={agents ?? []}
        known={fleetKnown}
        fleetFailed={fleetFailed}
      />
    </DetailPage>
  )
}
