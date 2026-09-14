import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ChevronRight, FileBracesCorner, Layers, Server } from 'lucide-react'
import type { Agent, Include, Module, Profile } from '@/lib/api/types'
import { profilesQuery } from '@/features/profiles/queries'
import { modulesQuery } from '@/features/modules/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching, selectorSummary, summariseAgents } from '@/lib/selector'
import { layerOrder } from '@/features/profiles/layering'
import { argDisplay, includeIssues } from '@/features/profiles/profiles'
import { cn } from '@/lib/utils'
import { subtextClass } from '@/components/typography'
import { DateTooltip } from '@/components/DateTooltip'
import { SelectorCard } from '@/components/SelectorCard'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailCode,
  DetailColumns,
  DetailEmpty,
  DetailPage,
  DetailSection,
  DetailStates,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { ConvergeNowButton } from '@/features/agents/components/ConvergeNowButton'
import { ProfileDryRunDialog } from '@/features/profiles/components/ProfileDryRunDialog'
import { DeclaredIn } from '@/components/DeclaredIn'
import { Card } from '@/components/ui/card'

// How a panel on this page reads a query it does not own.
//
// This page shows one profile out of three reads: the profiles list, the
// organisation's modules, and the fleet. A partial failure is the normal case -
// the profile can be perfectly fine while the fleet is unreachable - so each
// panel has to answer for its own query, and the three answers are not
// interchangeable. `pending` means we have not asked yet, `failed` means the
// controlplane did not answer, and `known` means it answered and this is what
// it said. Collapsing the first two into the panel's empty state is the bug
// features/list-failure.test.tsx exists for, one level down: "no agent matches
// this selector" sends an operator to rewrite a selector that is correct.
type PanelState = 'pending' | 'failed' | 'known'

// The placeholder a panel shows while its query is on its way, in the shape of
// the card that replaces it so the column does not redraw when the data lands.
//
// One role="status" for the surface and aria-hidden on the bars themselves,
// which is §2's rule and the reason this is a component rather than a Skeleton
// pasted into three panels: a screen reader reading out six grey rectangles is
// what happens when each call site decides for itself.
function PanelSkeleton({ label, rows = 2 }: { label: string; rows?: number }) {
  return (
    <div aria-busy>
      <p role="status" className="sr-only">
        loading {label}
      </p>
      <Card aria-hidden className="gap-0 divide-y divide-border p-0">
        {/* Keyed by index: these are fixed-length placeholder rows that never
            reorder, which is the one case §9 sanctions it for (ListLoading does
            the same). */}
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="px-4 py-2.5">
            <Skeleton className="h-4 w-2/3" />
          </div>
        ))}
      </Card>
    </div>
  )
}

// One module a profile includes, with the args it passes and anything wrong with
// them. It links through to the module, so a profile reads top-down:
// profile -> module -> document.
//
// A divided row on the same 4/2.5 grid as every other card row on the page,
// tinted rather than ringed when something is wrong with the args: a ring would
// draw a box inside a card that is already one.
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
      <div className="flex items-baseline gap-3">
        {/* break-words, not the `truncate` this carried. In the render
            `platform/observability/node-exporter` came out as
            `platform/observability/node-export…` in the aside column and
            `platform/obse…` at 560px - and the module name is the only thing
            identifying the row, with no tooltip and no copy of it anywhere
            nearby. Module names break at their slashes and hyphens, so wrapping
            costs a second line on the longest of them and clips none. */}
        <code className="min-w-0 break-words text-ui font-medium">{include.module}</code>
        {args.length === 0 && <span className={cn(subtextClass, 'ml-auto shrink-0')}>no args</span>}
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
        // Not `grid-cols-kv`, which is what this was, and the render is why.
        // That token's label track is minmax(0,auto), so its used width is the
        // label's max-content: a 61-character parameter name
        // (`observability_node_exporter_textfile_collector_directory_path`, no
        // break opportunity anywhere in it) took the entire aside column and
        // left the value track about one character wide. The value's own
        // `break-words` then shattered `/var/lib/node_exporter/...` into one
        // letter per line - a single args row roughly 1300px tall, running off
        // the bottom of the card and pushing "applies to" and the layer order
        // off the page. It is §3.3's pathology arrived at from the other end:
        // there a collapsed min-content starved the column, here an
        // unconstrained max-content starved its sibling.
        //
        // `break-words` on the label does not fix it, because overflow-wrap
        // does not lower min-content; a `max-w-*` on the label would, but it
        // would also pick a character count out of the air. A wrapping flex row
        // asks neither question: label and value sit side by side while they
        // both fit and the value drops to its own line when they do not, which
        // is the reading a `dl` means anyway.
        <dl className="mt-1.5 space-y-1">
          {args.map(([k, v]) => {
            // Through argDisplay rather than rendering `{v}`: an arg an operator
            // deliberately set to nothing (`motd = ""`) rendered as a key with
            // blank space beside it, which reads as unset - so the console
            // showed the module's default winning while the host gets the empty
            // string. See profiles.ts for the rest of the falsy cases.
            const shown = argDisplay(v)
            return (
              <div key={k} className="flex flex-wrap items-baseline gap-x-3">
                <dt className="min-w-0">
                  <code className={cn(subtextClass, 'break-words')}>{k}</code>
                </dt>
                <dd className="min-w-0">
                  <code
                    className={cn(
                      'break-words text-ui',
                      !shown.quoted && 'text-muted-foreground italic',
                    )}
                  >
                    {shown.text}
                  </code>
                </dd>
              </div>
            )
          })}
        </dl>
      )}
      {issues.length > 0 && (
        <ul className="mt-1.5 space-y-1">
          {/* Keyed with the index as well as the kind: two parameter blocks in
              one module can share a name, which produces two byte-identical
              `detail` strings and so two identical React keys. */}
          {issues.map((issue, i) => (
            <li
              key={`${issue.kind}-${i}`}
              className="flex items-baseline gap-1.5 text-ui text-destructive"
            >
              <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
              {/* min-w-0 + break-words on the sentence, because it is a flex
                  item and its default min-width is min-content: the longest
                  word in it is a module name, so `scrape_interval is not a
                  parameter of platform/observability/node-exporter` held the
                  line wider than the aside column and the Card's
                  `overflow-hidden` cut it at "is not a" and again mid-module. */}
              <span className="min-w-0 break-words">{issue.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )

  const className = cn('block px-4 py-2.5', issues.length > 0 && 'bg-destructive/5')

  return (
    <li>
      {module ? (
        <Link
          to="/modules/$moduleId"
          params={{ moduleId: module.id }}
          className={cn(
            // focus-ring-inset rather than the hand-written
            // `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`
            // this carried: the console has one focus treatment, and re-typing
            // the triple per call site is what made tabbing down a page change
            // ring weight between the rows of two different cards.
            'group focus-ring-inset transition-colors',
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
// A layer covering only some of this profile's agents is not part of one shared
// stack, so the row names where it actually applies. That "on <agents>" note
// goes on its own line: in a column this narrow it would otherwise squeeze the
// profile's name out of the row entirely.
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

  // Whether any two layers in this stack sit at the same priority. The order is
  // still not arbitrary when they do - the alphabetically later name is applied
  // last - but nothing on the row said so, so two rows wearing the same
  // "priority 20" badge read as a coin toss. layerOrder's own comment calls this
  // worth saying out loud; this is where it gets said.
  const tied = overlapping.some(
    ({ other }, i) => i > 0 && other.priority === overlapping[i - 1].other.priority,
  )

  return (
    <div className="space-y-2">
      {/* Which end of the list wins, spelled out. A numbered list reads as a
          ranking - an operator scanning it takes row 1 for the strongest, which
          is the exact opposite of what the controlplane does - and the page had
          nothing on it saying otherwise. Deliberately not claiming the last row
          "wins" outright: a layer covering only some of these agents wins only
          on those, which is what the per-row note beneath it is for. */}
      <p className={subtextClass}>
        applied top to bottom; a later profile overrides a resource an earlier one declares.
        {tied && ' profiles at the same priority are applied in name order.'}
      </p>
      {/* A Card + ul, not DetailCard: DetailCard emits the `dl` its DetailRows
          need, and these rows are links rather than term/definition pairs - an
          `<a>` is not permitted as a child of `dl`, so the list was invalid
          markup and the rows had no list semantics at all. IncludesCard above
          already does it this way. */}
      <Card className="gap-0 p-0">
        <ul className="divide-y divide-border">
          {overlapping.map(({ other, shared }, i) => {
            const current = other.id === profile.id
            const partial = !current && shared.length < mine.length
            const row = (
              <>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {/* min-w rather than a fixed w-4: past nine layers the second
                      digit was clipped, and the number is the whole point of the
                      column. */}
                  <span className={cn(subtextClass, 'min-w-4 shrink-0 text-right tabular-nums')}>
                    {i + 1}
                  </span>
                  {/* break-words, not truncate. A profile's name is the one
                      thing this row is identifying, and DetailRow's comment
                      records the same lesson from the other direction: the label
                      an operator needed was the part that disappeared. */}
                  <span className={cn('min-w-0 flex-1 break-words', current && 'font-medium')}>
                    {other.name}
                  </span>
                  <Badge variant="secondary" className="shrink-0 font-normal tabular-nums">
                    priority {other.priority}
                  </Badge>
                  {current ? (
                    <span className={cn(subtextClass, 'shrink-0')}>this profile</span>
                  ) : (
                    <ChevronRight
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                    />
                  )}
                </div>
                {partial && (
                  <p className={cn(subtextClass, 'mt-0.5 pl-7 break-words')}>
                    on {summariseAgents(shared)}
                  </p>
                )}
              </>
            )

            return (
              <li key={other.id}>
                {current ? (
                  <div className="bg-muted/40 px-4 py-2.5 text-sm">{row}</div>
                ) : (
                  <Link
                    to="/profiles/$profileId"
                    params={{ profileId: other.id }}
                    className="group focus-ring-inset block px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                  >
                    {row}
                  </Link>
                )}
              </li>
            )
          })}
        </ul>
      </Card>
    </div>
  )
}

// This profile's own place in the configuration model: the facts that select it,
// the profile, what it renders with, and where that lands. The same chain the
// profiles list draws generically, with this profile's values in it.
function stages(profile: Profile, includes: number, matched: number, known: boolean): FlowStage[] {
  return [
    // The selector is the hint and 'agent facts' is the label, not the other way
    // round. A Flow stage's label is `whitespace-nowrap` on purpose (see
    // components/Flow.tsx - it stopped "agent" being truncated to "age…"), so
    // putting a 60-character selector in it made one chip wider than the panel:
    // at 560px `role equals edge, environment equals production, datacentre
    // equals eu-central-1` ran past the card and past the page container. The
    // hint wraps, which is where a value this long belongs, and the label now
    // matches the generic chain the list page draws.
    { label: 'agent facts', hint: selectorSummary(profile.selector), icon: Server },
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
  modulesState,
  agents,
  fleetState,
}: {
  profile: Profile
  all: Profile[]
  modules?: Module[]
  modulesState: PanelState
  agents: Agent[]
  fleetState: PanelState
}) {
  const includes = profile.includes ?? []
  const byName = new Map((modules ?? []).map((m) => [m.name, m]))
  const matched = agentsMatching(profile.selector, agents)

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(profile, includes.length, matched.length, fleetState === 'known')}>
        <p>
          the document below renders per agent with that agent&apos;s facts, the{' '}
          {/* prose-link, the named utility for a link inside running prose. It
              was typed out here as its three constituent classes, which is how
              "a link in a sentence" ended up with three appearances across the
              console depending on which file the sentence was in. */}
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

            <DetailSection
              label="includes"
              action={
                // Say why the args are unchecked, rather than silently dropping
                // the issue markers an operator may have come here to read.
                // Pending and failed are separate sentences: silence while the
                // modules are on their way reads as "nothing is wrong with any
                // of these includes", which is an answer the console does not
                // have yet. The failed wording matches the list page's, so one
                // outage is not described two ways.
                modulesState === 'failed' ? (
                  <span className={cn(subtextClass, 'text-right')}>
                    modules could not be loaded, so include args are unchecked.
                  </span>
                ) : (
                  modulesState === 'pending' && (
                    <span role="status" className={cn(subtextClass, 'text-right')}>
                      checking args…
                    </span>
                  )
                )
              }
            >
              {includes.length === 0 ? (
                <DetailEmpty>
                  this profile includes no modules; its document stands alone.
                </DetailEmpty>
              ) : (
                <IncludesCard
                  includes={includes}
                  modules={byName}
                  modulesKnown={modulesState === 'known'}
                />
              )}
            </DetailSection>

            <DetailSection
              label="applies to"
              action={
                fleetState === 'known' && (
                  <span className={cn(subtextClass, 'tabular-nums')}>
                    {matched.length} of {agents.length}
                  </span>
                )
              }
            >
              {/* Three readings, in this order, because the last two are not the
                  same sentence. "no agent matches this selector" is a claim
                  about the operator's konfig.hcl, and only a controlplane that
                  actually answered is entitled to make it - shown for a fetch
                  that failed it sends somebody to rewrite a selector that is
                  correct, while the thing that is broken says nothing. */}
              {fleetState === 'pending' ? (
                <PanelSkeleton label="the fleet" rows={3} />
              ) : fleetState === 'failed' ? (
                <DetailEmpty>
                  the fleet could not be loaded from the controlplane, so the agents this profile
                  applies to are unknown.
                </DetailEmpty>
              ) : matched.length === 0 ? (
                <DetailEmpty>
                  no agent matches this selector, so this profile converges nowhere today.
                </DetailEmpty>
              ) : (
                // Card + ul for the same reason as MergeOrder: these rows are
                // links, and an `<a>` has no business inside DetailCard's `dl`.
                <Card className="gap-0 p-0">
                  <ul className="divide-y divide-border">
                    {matched.map((agent) => (
                      <li key={agent.id}>
                        <Link
                          to="/agents/$agentId"
                          params={{ agentId: agent.id }}
                          className="group focus-ring-inset flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                        >
                          <span className="min-w-0 break-words font-medium">{agent.name}</span>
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

            {/* Rendered whatever the fleet read did, rather than only when it
                succeeded. Gated on success the whole section vanished on a
                failed or in-flight fetch, so the answer to "who overrides this
                profile" was simply absent with nothing saying why - and the
                aside shortened and then grew again when the fleet landed, which
                on a page with links in it is a click landing on the wrong row. */}
            <DetailSection label="applied in this order">
              {fleetState === 'pending' ? (
                <PanelSkeleton label="the layer order" rows={3} />
              ) : fleetState === 'failed' ? (
                <DetailEmpty>
                  the fleet could not be loaded from the controlplane, so which profiles share these
                  agents, and in what order they are applied, is unknown.
                </DetailEmpty>
              ) : (
                <MergeOrder profile={profile} all={all} agents={agents} />
              )}
            </DetailSection>

            <p className={subtextClass}>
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

// Which of the three readings a secondary query is giving, in the one order that
// is correct: not-yet-asked before failed before answered. `isSuccess` rather
// than `data != null` for the last one, because `data === undefined` is also
// what a failure looks like.
function panelState(query: { isPending: boolean; isSuccess: boolean }): PanelState {
  if (query.isPending) return 'pending'
  return query.isSuccess ? 'known' : 'failed'
}

// The fleet's facts make "applies to" and the layer order concrete rather than
// theoretical; the matcher mirrors pkg/targeting (see lib/selector.ts).
export function View() {
  const { profileId } = useParams({ strict: false })
  // isPending, not isLoading. v5's isLoading is `isPending && isFetching`, so a
  // first load that is paused rather than in flight - an offline browser, a
  // retry inside its backoff - leaves it false with no data at all, and the
  // branch below would walk past the skeleton into "profile not found": the
  // console telling an operator their repo no longer declares a profile, having
  // asked nobody anything.
  const profiles = useQuery(profilesQuery())
  const modules = useQuery(modulesQuery())
  const agents = useQuery(agentsQuery())
  const profile = profiles.data?.find((p) => p.id === profileId)
  const fleetState = panelState(agents)
  const modulesState = panelState(modules)

  return (
    // DetailStates rather than the three branches this page spelled out, and the
    // reason is the one it got wrong: `isError` rendered a DetailPage wrapping a
    // DetailEmpty, so a controlplane that did not answer produced a page whose
    // body was a quiet grey card - the same treatment as "this profile declares
    // nothing". A failed fetch that does not read as a failure is the worst
    // outcome on the page, because the operator goes and looks at a repo that is
    // fine. DetailError says what failed and where to look, and DetailStates
    // fixes the branch order so a future edit cannot reintroduce it.
    //
    // notFoundHint is left at its default: `konfig.hcl` in the git source is the
    // only way a profile exists, nothing can be written over the API or from the
    // console, so "it may have been removed from the git source" is exactly
    // right here - unlike the agent page, which has to pass its own.
    <DetailStates
      isPending={profiles.isPending}
      isError={profiles.isError}
      entity={profile}
      subject="profile"
      backTo="/profiles"
      backLabel="profiles"
    >
      {(profile) => {
        // Derived inside the branch rather than above it, so nothing here has to
        // invent a selector or an includes list for a profile that may not
        // exist - which is the same mistake DetailStates' function child exists
        // to prevent, one level down.
        const includes = profile.includes ?? []
        const matched = agentsMatching(profile.selector, agents.data ?? [])
        const issues = includes.reduce(
          (total, include) =>
            total +
            includeIssues(
              include,
              (modules.data ?? []).find((m) => m.name === include.module),
            ).length,
          0,
        )

        return (
          <DetailPage
            backTo="/profiles"
            backLabel="profiles"
            subject="profile"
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
              <code className="min-w-0 break-words text-ui">
                {selectorSummary(profile.selector)}
              </code>,
              `${includes.length} module${includes.length === 1 ? '' : 's'}`,
              fleetState === 'known' && `${matched.length} agent${matched.length === 1 ? '' : 's'}`,
              modulesState === 'known' && issues > 0 && (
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
              all={profiles.data ?? []}
              modules={modules.data}
              modulesState={modulesState}
              agents={agents.data ?? []}
              fleetState={fleetState}
            />
          </DetailPage>
        )
      }}
    </DetailStates>
  )
}
