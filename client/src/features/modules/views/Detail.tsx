import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, FileBracesCorner, Layers, Package, Server } from 'lucide-react'
import type { Module, Profile } from '@/lib/api/types'
import { modulesQuery } from '@/features/modules/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching } from '@/lib/selector'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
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
      <FlowPanel stages={stages(module, usedBy, reach)}>
        <p>
          a module carries no selector of its own: it reaches an agent only through the{' '}
          <Link to="/profiles" className="underline underline-offset-4 hover:text-foreground">
            profiles
          </Link>{' '}
          that include it. the document below renders with that agent&apos;s facts, its{' '}
          <Link to="/values" className="underline underline-offset-4 hover:text-foreground">
            values
          </Link>
          , and the args the include passes as <code className="text-xs">params.&lt;name&gt;</code>,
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
                        <code className="break-all text-xs text-muted-foreground">{p.name}</code>
                      </dt>
                      <dd className="min-w-0 text-right">
                        {p.default == null ? (
                          <Badge variant="secondary" className="font-normal">
                            required
                          </Badge>
                        ) : (
                          <code className="break-all text-xs text-muted-foreground">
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
                  <span className="text-xs tabular-nums text-muted-foreground">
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
                <DetailCard>
                  {usedBy.map((p) => (
                    <Link
                      key={p.id}
                      to="/profiles/$profileId"
                      params={{ profileId: p.id }}
                      className="group flex items-center gap-3 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                      <span className="min-w-0 truncate font-medium">{p.name}</span>
                      <ChevronRight
                        aria-hidden
                        className="ml-auto size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                      />
                    </Link>
                  ))}
                </DetailCard>
              )}
            </DetailSection>

            <p className="text-xs text-muted-foreground">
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
  // A failed sync list must not be reported as a deleted module: the operator
  // would go looking in the git repo for something that is still declared there.
  if (isError)
    return (
      <Card className="flex flex-col items-center gap-2 py-16 text-center">
        <p className="font-medium">modules could not be loaded</p>
        <p className="text-sm text-muted-foreground">
          the request to the controlplane failed.{' '}
          <Link to="/modules" className="underline underline-offset-4">
            back to modules
          </Link>
        </p>
      </Card>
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
  // Every agent this module lands on, through the profiles that include it: a
  // module is only as live as the profiles carrying it.
  const reached = new Set(
    usedBy.flatMap((p) => agentsMatching(p.selector, agents ?? []).map((a) => a.id)),
  )

  return (
    <DetailPage
      backTo="/modules"
      backLabel="modules"
      title={<span className="font-mono">{module.name}</span>}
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
        reach={fleetKnown ? reached.size : null}
      />
    </DetailPage>
  )
}
