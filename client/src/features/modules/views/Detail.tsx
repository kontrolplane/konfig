import { useMemo } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, FileBracesCorner, Layers, Package, Server } from 'lucide-react'
import type { Agent, Module, Profile } from '@/lib/api/types'
import { modulesQuery } from '@/features/modules/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { agentsQuery } from '@/features/agents/queries'
import { defaultLiteral, isRequired, requiredCount } from '@/features/modules/parameters'
import { agentsMatching } from '@/lib/selector'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import { subtextClass } from '@/components/typography'
import {
  DetailCard,
  DetailCode,
  DetailColumns,
  DetailEmpty,
  DetailPage,
  DetailSection,
  DetailStates,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { DeclaredIn } from '@/components/DeclaredIn'
import { PanelError, PanelSkeleton } from '@/components/PanelStates'

// This module's own place in the configuration model: who includes it, the
// module, what it renders with, and how far that reaches. A module has no
// selector of its own (it travels on the profiles that include it), which is
// exactly what the first stage of the chain says.
// `usedBy` is null until the profile list is known, for the same reason `reach`
// is: the first stage read `usedBy.length === 0` off a list the console did not
// have yet, so for as long as the profiles were in flight - and for good after
// they failed - the chain opened with "no profile includes it". That is a
// finding about the operator's repo, stated from no evidence, and it is the one
// sentence on this page that sends them to their git source to fix something
// that is not broken. The last stage already avoided exactly this with its own
// null; the first one did not.
function stages(module: Module, usedBy: Profile[] | null, reach: number | null): FlowStage[] {
  const params = module.parameters ?? []

  return [
    usedBy === null
      ? { label: 'the profiles that include it', icon: Layers, to: '/profiles' }
      : usedBy.length === 0
        ? { label: 'no profile includes it', icon: Layers, to: '/profiles' }
        : {
            label: usedBy.length === 1 ? usedBy[0].name : `${usedBy.length} profiles`,
            hint: 'includes it with args',
            icon: Layers,
            to: usedBy.length === 1 ? '/profiles/$profileId' : '/profiles',
            params: usedBy.length === 1 ? { profileId: usedBy[0].id } : undefined,
          },
    {
      label: module.name,
      hint: `${params.length} parameter${params.length === 1 ? '' : 's'}`,
      icon: Package,
      subject: true,
    },
    { label: 'renders', hint: 'params, facts, values', icon: FileBracesCorner },
    {
      label:
        reach === null
          ? 'the agents those profiles match'
          : `${reach} agent${reach === 1 ? '' : 's'}`,
      icon: Server,
    },
  ]
}

// The parameter contract, which is the substance of this page: what an include
// has to supply, and what it gets if it does not.
//
// This was a shared key column (`grid-cols-kv`, a minmax(0,auto)/minmax(0,1fr)
// subgrid) with `break-all` on both the name and the default, and rendering it
// is what showed that it cannot hold this data. In a ~370px aside the auto
// track took its max-content - the 57-character parameter name - and left the
// 1fr track about one character wide; `break-all` then happily broke the
// default `/var/lib/node_exporter/textfile_collectors` at every character, so
// one row rendered as a 40-line vertical column of single letters and the used-
// by panel below it was pushed a thousand pixels off screen. §3.3 of the audit,
// exactly: `break-all` puts min-content at one character, so nothing stops a
// track from collapsing to that.
//
// `break-words` on the same subgrid does not fix it - the track sizing is the
// half that is wrong, and a 1fr track with a min of 0 can still be squeezed to
// nothing, at which point break-words breaks per character too. So the row is
// a wrapping flex line instead: `port = 9100` reads exactly as it did, name at
// the start and default at the end, and a pair too long for one line puts the
// default on its own line at full width rather than into a one-character
// gutter. `break-words` on both, because a parameter name and a path are
// structured identifiers that should break only when genuinely forced.
//
// The cost is the shared key column, which this page no longer has: with names
// from 4 to 60 characters there was no column width that was not either mostly
// empty or starving the defaults. index.css still names modules detail as a
// `grid-cols-kv` caller in that token's comment - that line is now stale, and
// index.css belongs to another audit.
function Parameters({ parameters }: { parameters: Module['parameters'] }) {
  const params = parameters ?? []

  if (params.length === 0) return <DetailEmpty>this module takes no parameters.</DetailEmpty>

  return (
    <DetailCard>
      {params.map((p) => (
        <div
          key={p.name}
          className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-2.5"
        >
          <dt className="min-w-0">
            <code className={cn(subtextClass, 'break-words')}>{p.name}</code>
          </dt>
          <dd className="min-w-0">
            {isRequired(p) ? (
              // A word, not a styled absence. A required parameter and one that
              // defaults to something falsy both leave this column with nothing
              // obvious to print, and they are opposite instructions: one says
              // "you must pass this", the other says "leave it alone unless you
              // mean to change it".
              <Badge variant="secondary" className="font-normal">
                required
              </Badge>
            ) : (
              // Foreground rather than muted, matching the value detail page's
              // key/value rows: the name is the label and the default is the
              // datum, and with both in the muted step the card read as one
              // grey column with nothing to anchor the eye.
              <code className="break-words text-ui">
                {/* Two renderings of the same fact, because "=" is punctuation
                    a screen reader is free to skip - and skipped, "8080" beside
                    a parameter name reads as its value rather than as its
                    fallback. See parameters.ts for why the literal goes through
                    a function at all. */}
                <span className="sr-only">defaults to </span>
                <span aria-hidden>= </span>
                {defaultLiteral(p.default)}
              </code>
            )}
          </dd>
        </div>
      ))}
    </DetailCard>
  )
}

// The profiles that include this module, as four readings rather than one.
//
// All four used to be a DetailEmpty - the same quiet card with a different
// sentence - so "the profiles have not arrived yet", "the profiles could not be
// loaded" and "nothing includes this module" were one shape. Only the last is an
// empty state: the first is a pending read, which gets a placeholder in the
// shape of the list it stands in for, and the second is a failed one, which gets
// the shared EmptyState's error tone so it cannot be mistaken for a module
// nothing uses. Getting those two the wrong way round is the worst reading on
// the page - "no profile includes this module" is what sends an operator to
// their git repo to fix a repo that is fine.
//
// PanelError rather than DetailError, which is the primitive §1 names:
// DetailError is the page-level card (py-16, its own back link) that replaces a
// whole detail page, and this is one panel of three in a narrow aside. The
// reading it owes - that the request to the controlplane failed - is in the
// hint, which is the part that matters.
function IncludedBy({
  usedBy,
  known,
  failed,
}: {
  usedBy: Profile[]
  known: boolean
  failed: boolean
}) {
  if (failed)
    return (
      <PanelError
        icon={Layers}
        title="profiles unavailable"
        hint="the request to the controlplane failed, so which profiles include this module is unknown."
      />
    )

  // The shared placeholder, in the divided-row shape of the list below: the
  // loose two-bar card this was redrew into a taller list when the profiles
  // landed.
  if (!known) return <PanelSkeleton label="the profiles that include this module" />

  if (usedBy.length === 0)
    return (
      <DetailEmpty>
        no profile includes this module, so nothing it declares reaches an agent.
      </DetailEmpty>
    )

  // A plain Card with a ul rather than DetailCard: DetailCard wraps its children
  // in a `dl`, whose content model is dt/dd groups only, and these rows are
  // links rather than key/value pairs - so they rendered as a definition list
  // with no terms in it, which announces as a list of nothing. The `divide-y`
  // that DetailCard puts on its dl is reproduced on the ul, so the card looks
  // exactly as it did.
  return (
    <Card className="gap-0 p-0">
      <ul className="divide-y divide-border">
        {usedBy.map((p) => (
          <li key={p.id}>
            <Link
              to="/profiles/$profileId"
              params={{ profileId: p.id }}
              // focus-ring-inset, index.css's name for the edge-to-edge ring:
              // the triple was hand-written here, and hand-written it was a
              // ring-2 against the ring-3/50 every other focusable thing in the
              // console draws - so tabbing from the card above into this list
              // visibly changed the ring's weight.
              className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
            >
              <span className="min-w-0 truncate font-medium">{p.name}</span>
              <ChevronRight
                aria-hidden
                className="ml-auto size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
              />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  )
}

function ModuleDetail({
  module,
  usedBy,
  known,
  failed,
  reach,
}: {
  module: Module
  usedBy: Profile[]
  // Whether the profiles that would include this module have loaded: without
  // that, "no profile includes this module" is a guess, not an answer.
  known: boolean
  // And whether asking for them failed, which is a different answer again.
  failed: boolean
  // null until the fleet is known: "reaches 0 agents" would read as a finding
  // rather than a list that has not arrived yet.
  reach: number | null
}) {
  return (
    <div className="space-y-6">
      {/* label because this chain is the first thing on the page, with no
          heading above it to have already said what it is: without a name an
          ordered list of four chips announces as "list, 4 items", which is true
          and useless. docs for the same reason ConfigFlow passes it on the list
          page - selectors, priority and includes are all documented under
          "targeting", and this panel is the same explanation from one module's
          position. */}
      <FlowPanel
        stages={stages(module, known ? usedBy : null, reach)}
        label="how this module reaches an agent"
        docs="targeting"
      >
        <p>
          a module carries no selector of its own: it reaches an agent only through the{' '}
          <Link to="/profiles" className="prose-link">
            profiles
          </Link>{' '}
          that include it. the document below renders with that agent&apos;s facts, its{' '}
          <Link to="/values" className="prose-link">
            values
          </Link>
          , and the args the include passes as <code className="text-ui">params.&lt;name&gt;</code>,
          and expands before the including profile&apos;s own document, so that profile can override
          anything this declares.
        </p>
      </FlowPanel>

      <DetailColumns
        aside={
          <>
            <DetailSection label="parameters">
              <Parameters parameters={module.parameters} />
            </DetailSection>

            <DetailSection
              label="used by"
              action={
                known &&
                usedBy.length > 0 &&
                reach !== null && (
                  <span className={cn(subtextClass, 'tabular-nums')}>
                    reaches {reach} agent{reach === 1 ? '' : 's'}
                  </span>
                )
              }
            >
              <IncludedBy usedBy={usedBy} known={known} failed={failed} />
            </DetailSection>

            <p className={subtextClass}>
              created <DateTooltip date={module.created_at} /> &middot; updated{' '}
              <DateTooltip date={module.updated_at} />
            </p>
          </>
        }
      >
        <DetailSection label="document">
          {/* The module is loaded by the time this renders (DetailStates owns
              the other three readings), so an empty document is a fact about
              the repo rather than a fetch that has not answered. */}
          {module.document ? (
            <DetailCode>{module.document}</DetailCode>
          ) : (
            <DetailEmpty>this module has an empty document.</DetailEmpty>
          )}
          <DeclaredIn path={module.document_path} />
        </DetailSection>
      </DetailColumns>
    </div>
  )
}

// Every agent this module lands on, through the profiles that include it: a
// module is only as live as the profiles carrying it.
//
// A failed sync list must not be reported as a deleted module: the operator
// would go looking in the git repo for something that is still declared there.
// The loading / failed / not-found order is DetailStates' now rather than this
// page's. It was re-typed here, with the error branch rendering a hand-built
// Card that neither read as the console's error panel nor offered the way back
// that DetailNotFound already did, and the loading branch swapping the whole
// page for a DetailSkeleton - which takes the back link with it and leaves an
// operator watching a slow controlplane with nowhere to go. The not-found hint
// is DetailNotFound's default, and it is the right one here: konfig.hcl is the
// only place a module is declared, and nothing in the console or the api can
// write one.
//
// Only the modules query drives those three readings. The profiles and the
// fleet are separate queries and their failures are reported inside the panels
// that depend on them (see IncludedBy): a module's parameters and document are
// worth reading with the profile list down, so blowing the page away over it
// would hide the config to report the weather.
export function View() {
  const { moduleId } = useParams({ strict: false })
  const { data: modules, isPending, isError } = useQuery(modulesQuery())
  const {
    data: profiles,
    isSuccess: profilesKnown,
    isError: profilesFailed,
  } = useQuery(profilesQuery())
  const { data: agents, isSuccess: fleetKnown } = useQuery(agentsQuery())

  return (
    <DetailStates
      isPending={isPending}
      isError={isError}
      entity={modules?.find((m) => m.id === moduleId)}
      subject="module"
      backTo="/modules"
      backLabel="modules"
    >
      {(module) => (
        <ModuleBody
          module={module}
          profiles={profiles ?? NO_PROFILES}
          agents={agents ?? NO_AGENTS}
          profilesKnown={profilesKnown}
          profilesFailed={profilesFailed}
          fleetKnown={fleetKnown}
        />
      )}
    </DetailStates>
  )
}

// Stable empty lists, so a missing query does not hand the memos below a fresh
// `[]` identity on every render and defeat them.
const NO_PROFILES: Profile[] = []
const NO_AGENTS: Agent[] = []

// The loaded page, as a component of its own rather than inline in DetailStates'
// render function, so that it can hold hooks. The reach count runs every
// including profile's selector over the whole fleet - profiles x agents - and it
// used to do so on every render, which on this page is every 10s fleet poll and
// every unrelated re-render besides. Memoised on what it reads, it runs when
// the module, the profiles or the fleet actually change.
function ModuleBody({
  module,
  profiles,
  agents,
  profilesKnown,
  profilesFailed,
  fleetKnown,
}: {
  module: Module
  profiles: Profile[]
  agents: Agent[]
  profilesKnown: boolean
  profilesFailed: boolean
  fleetKnown: boolean
}) {
  const params = module.parameters ?? []
  const required = requiredCount(params)
  const usedBy = useMemo(
    () => profiles.filter((p) => (p.includes ?? []).some((inc) => inc.module === module.name)),
    [profiles, module.name],
  )
  const reach = useMemo(() => {
    const reached = new Set<string>()
    for (const profile of usedBy) {
      for (const agent of agentsMatching(profile.selector, agents)) reached.add(agent.id)
    }
    return reached.size
  }, [usedBy, agents])

  return (
    <DetailPage
      backTo="/modules"
      backLabel="modules"
      subject="module"
      title={<span className="font-mono">{module.name}</span>}
      documentTitle={module.name}
      meta={[
        `${params.length} parameter${params.length === 1 ? '' : 's'}`,
        required > 0 && `${required} required`,
        profilesKnown && `used by ${usedBy.length} profile${usedBy.length === 1 ? '' : 's'}`,
        <>
          updated <DateTooltip date={module.updated_at} />
        </>,
      ]}
    >
      <ModuleDetail
        module={module}
        usedBy={usedBy}
        known={profilesKnown}
        failed={profilesFailed}
        reach={fleetKnown ? reach : null}
      />
    </DetailPage>
  )
}
