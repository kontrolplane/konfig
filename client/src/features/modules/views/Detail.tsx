import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  ChevronRight,
  FileBracesCorner,
  Layers,
  Package,
  Server,
} from 'lucide-react'
import type { Include, Module, Profile } from '@/lib/api/types'
import { modulesQuery } from '@/features/modules/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { agentsQuery } from '@/features/agents/queries'
import { includeIssues } from '@/features/profiles/profiles'
import { agentsMatching } from '@/lib/selector'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import {
  DetailCard,
  DetailCode,
  DetailColumns,
  DetailEmpty,
  DetailError,
  DetailNotFound,
  DetailPage,
  DetailSection,
  DetailSkeleton,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { DeclaredIn } from '@/components/DeclaredIn'
import { Card } from '@/components/ui/card'

// This module's own place in the configuration model: who includes it, the
// module, what it renders with, and how far that reaches. A module has no
// selector of its own (it travels on the profiles that include it), which is
// exactly what the first stage of the chain says.
function stages(module: Module, usedBy: Profile[], reach: number | null): FlowStage[] {
  const params = module.parameters ?? []

  return [
    usedBy.length === 0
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

// One profile that includes this module, with the args it passes and anything
// wrong with them.
//
// The list used to be profile names alone, which leaves the question this page
// exists to answer - "does every include of this module satisfy its
// parameters?" - unanswerable from the page that has both halves of it. A
// required parameter nobody passes renders empty on the agent and says nothing,
// so the same check the profile page runs on its own includes runs here, from
// the other side.
function UsedByRow({ profile, module }: { profile: Profile; module: Module }) {
  const includes = (profile.includes ?? []).filter((inc) => inc.module === module.name)
  const issues = includes.flatMap((inc) => includeIssues(inc, module))

  return (
    <li>
      <Link
        to="/profiles/$profileId"
        params={{ profileId: profile.id }}
        className={cn(
          'focus-ring-inset group block px-4 py-2.5 text-sm transition-colors',
          issues.length > 0 ? 'bg-warning/5 hover:bg-warning/10' : 'hover:bg-muted/40',
        )}
      >
        <div className="flex items-center gap-3">
          <span className="min-w-0 truncate font-medium">{profile.name}</span>
          {issues.length > 0 && (
            <Badge variant="warning" className="ml-auto shrink-0 font-normal tabular-nums">
              <AlertTriangle aria-hidden />
              {issues.length} {issues.length === 1 ? 'issue' : 'issues'}
            </Badge>
          )}
          <ChevronRight
            aria-hidden
            className={cn(
              'size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground',
              issues.length === 0 && 'ml-auto',
            )}
          />
        </div>
        {includes.map((inc, i) => (
          <IncludeArgs key={i} include={inc} />
        ))}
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
      </Link>
    </li>
  )
}

// The args one include passes, on the same shared key column the parameters
// card above uses, so a reader can put the two side by side.
function IncludeArgs({ include }: { include: Include }) {
  const args = Object.entries(include.args ?? {})

  if (args.length === 0) {
    return <p className="mt-1 text-ui text-muted-foreground">no args: every parameter defaults</p>
  }

  return (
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
  const params = module.parameters ?? []

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(module, usedBy, reach)} docs="targeting">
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
              {params.length === 0 ? (
                <DetailEmpty>this module takes no parameters.</DetailEmpty>
              ) : (
                // A shared key column (subgrid), as on the value detail page: a
                // parameter name and its default are both authored strings that can
                // be long, and a fixed label column would clip them. Handed to
                // DetailCard, which owns the dl now, so the rows are not wrapped in
                // a second one.
                <DetailCard listClassName="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)]">
                  {params.map((p, i) => (
                    <div
                      key={p.name}
                      className={cn(
                        'col-span-full grid grid-cols-subgrid items-baseline gap-x-4 px-4 py-2.5',
                        i > 0 && 'border-t border-border',
                      )}
                    >
                      <dt className="min-w-0">
                        <code className="break-all text-ui text-muted-foreground">{p.name}</code>
                      </dt>
                      <dd className="min-w-0 text-right">
                        {p.default == null ? (
                          <Badge variant="secondary" className="font-normal">
                            required
                          </Badge>
                        ) : (
                          <code className="break-all text-ui text-muted-foreground">
                            {/* An empty default is a real declaration ("optional,
                                and empty unless passed"), so it is written as the
                                empty string rather than left as a bare "=" with
                                nothing after it, which reads as a rendering bug. */}
                            = {p.default === '' ? '""' : p.default}
                          </code>
                        )}
                      </dd>
                    </div>
                  ))}
                </DetailCard>
              )}
            </DetailSection>

            <DetailSection
              label="used by"
              action={
                known &&
                usedBy.length > 0 &&
                reach !== null && (
                  <span className="text-ui tabular-nums text-muted-foreground">
                    reaches {reach} agent{reach === 1 ? '' : 's'}
                  </span>
                )
              }
            >
              {failed ? (
                <DetailEmpty>
                  the profiles that include this module could not be loaded.
                </DetailEmpty>
              ) : !known ? (
                <DetailEmpty>loading the profiles that include this module…</DetailEmpty>
              ) : usedBy.length === 0 ? (
                <DetailEmpty>
                  no profile includes this module, so nothing it declares reaches an agent.
                </DetailEmpty>
              ) : (
                /* A plain Card with a `ul`, not DetailCard: DetailCard renders a
                   `dl`, and these rows are links carrying their own `dl` of
                   args - a `dl` inside a `dl`. The profile page's includes card
                   already does it this way. */
                <Card className="gap-0 p-0">
                  <ul className="divide-y divide-border">
                    {usedBy.map((p) => (
                      <UsedByRow key={p.id} profile={p} module={module} />
                    ))}
                  </ul>
                </Card>
              )}
            </DetailSection>

            <p className="text-ui text-muted-foreground">
              created <DateTooltip date={module.created_at} /> &middot; updated{' '}
              <DateTooltip date={module.updated_at} />
            </p>
          </>
        }
      >
        <DetailSection label="document">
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

// A failed sync list must not be reported as a deleted module: the operator
// would go looking in the git repo for something that is still declared there.
//
// Every agent this module lands on, through the profiles that include it: a
// module is only as live as the profiles carrying it.
export function View() {
  const { moduleId } = useParams({ strict: false })
  const { data: modules, isPending, isError } = useQuery(modulesQuery())
  const {
    data: profiles,
    isSuccess: profilesKnown,
    isError: profilesFailed,
  } = useQuery(profilesQuery())
  const { data: agents, isSuccess: fleetKnown } = useQuery(agentsQuery())
  const module = modules?.find((m) => m.id === moduleId)

  if (isPending) return <DetailSkeleton />
  // DetailError rather than a hand-built copy of it: five pages carried this
  // same card in four wordings, and this was one of them.
  if (isError)
    return (
      <DetailError backTo="/modules" backLabel="modules">
        modules could not be loaded
      </DetailError>
    )
  if (!module)
    return (
      <DetailNotFound backTo="/modules" backLabel="modules">
        module not found
      </DetailNotFound>
    )

  const params = module.parameters ?? []
  const required = params.filter((p) => p.default == null).length
  const usedBy = (profiles ?? []).filter((p) =>
    (p.includes ?? []).some((inc) => inc.module === module.name),
  )
  const reached = new Set(
    usedBy.flatMap((p) => agentsMatching(p.selector, agents ?? []).map((a) => a.id)),
  )
  // Every include of this module across the fleet's profiles, checked against
  // the parameters declared right here: an unset required parameter is a silent
  // empty render on the agent, and the meta strip is where the profile page
  // says the same thing.
  const issues = usedBy.reduce(
    (total, p) =>
      total +
      (p.includes ?? [])
        .filter((inc) => inc.module === module.name)
        .reduce((n, inc) => n + includeIssues(inc, module).length, 0),
    0,
  )

  return (
    <DetailPage
      backTo="/modules"
      backLabel="modules"
      // data-verbatim: the chrome rule lowercases every h1, and a module name is
      // data somebody else owns - `NginxTLS` rendered as `nginxtls` here while
      // the list row one click away showed it as declared. font-mono does not
      // reset text-transform on its own.
      title={
        <span data-verbatim className="font-mono">
          {module.name}
        </span>
      }
      meta={[
        `${params.length} parameter${params.length === 1 ? '' : 's'}`,
        required > 0 && `${required} required`,
        profilesKnown && `used by ${usedBy.length} profile${usedBy.length === 1 ? '' : 's'}`,
        issues > 0 && (
          <Badge variant="warning" className="font-normal">
            <AlertTriangle aria-hidden />
            {issues} include {issues === 1 ? 'issue' : 'issues'}
          </Badge>
        ),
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
        reach={fleetKnown ? reached.size : null}
      />
    </DetailPage>
  )
}
