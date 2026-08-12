import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import type { Module, Profile } from '@/lib/api/types'
import { modulesQuery } from '@/lib/queries/modules'
import { profilesQuery } from '@/lib/queries/profiles'
import { agentsQuery } from '@/lib/queries/agents'
import { agentsMatching } from '@/lib/selector'
import { DateTooltip } from '@/components/DateTooltip'
import {
  DetailCard,
  DetailCode,
  DetailColumns,
  DetailEmpty,
  DetailNotFound,
  DetailPage,
  DetailRow,
  DetailSection,
  DetailSkeleton,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'

function ModuleDetail({
  module,
  usedBy,
  known,
  reach,
}: {
  module: Module
  usedBy: Profile[]
  // Whether the profiles that would include this module have loaded: without
  // that, "no profile includes this module" is a guess, not an answer.
  known: boolean
  reach: number
}) {
  const params = module.parameters ?? []

  return (
    <DetailColumns
      aside={
        <>
          <DetailSection label="parameters">
            {params.length === 0 ? (
              <DetailEmpty>this module takes no parameters.</DetailEmpty>
            ) : (
              <DetailCard>
                {params.map((p) => (
                  <DetailRow key={p.name} label={<code className="text-xs">{p.name}</code>}>
                    {p.default != null ? (
                      <code className="text-xs font-normal text-muted-foreground">
                        = {p.default}
                      </code>
                    ) : (
                      <Badge variant="secondary" className="font-normal">
                        required
                      </Badge>
                    )}
                  </DetailRow>
                ))}
              </DetailCard>
            )}
          </DetailSection>

          <DetailSection
            label="used by"
            action={
              known &&
              usedBy.length > 0 && (
                <span className="text-xs tabular-nums text-muted-foreground">
                  reaches {reach} agent{reach === 1 ? '' : 's'}
                </span>
              )
            }
          >
            {!known ? (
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
      </DetailSection>
    </DetailColumns>
  )
}

export function View() {
  const { moduleId } = useParams({ strict: false })
  const { data: modules, isPending } = useQuery(modulesQuery())
  const { data: profiles, isSuccess: profilesKnown } = useQuery(profilesQuery())
  const { data: agents } = useQuery(agentsQuery())
  const module = modules?.find((m) => m.id === moduleId)

  if (isPending) return <DetailSkeleton />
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
      <ModuleDetail module={module} usedBy={usedBy} known={profilesKnown} reach={reached.size} />
    </DetailPage>
  )
}
