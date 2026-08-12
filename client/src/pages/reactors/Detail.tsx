import { useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import type { Reactor } from '@/lib/api/types'
import { reactorsQuery } from '@/lib/queries/reactors'
import { reactorPattern, reactorTarget } from '@/lib/reactor'
import { DateTooltip } from '@/components/DateTooltip'
import {
  DetailCard,
  DetailCode,
  DetailEmpty,
  DetailGrid,
  DetailNotFound,
  DetailPage,
  DetailRow,
  DetailSection,
  DetailSkeleton,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'

// What the action's target row is called, per action kind.
const TARGET_LABEL: Record<Reactor['action'], string> = {
  converge: 'converges',
  run: 'function',
  webhook: 'webhook url',
}

function ReactorDetail({ reactor }: { reactor: Reactor }) {
  const args = reactor.args ?? {}
  const hasArgs = Object.keys(args).length > 0

  return (
    <DetailGrid>
      <DetailSection label="trigger">
        <DetailCard>
          <DetailRow label="category">
            <code className="text-xs font-normal">{reactor.category || 'any'}</code>
          </DetailRow>
          <DetailRow label="event">
            <code className="text-xs font-normal">{reactor.event || 'any'}</code>
          </DetailRow>
          <DetailRow label="pattern">
            <code className="text-xs font-normal">{reactorPattern(reactor)}</code>
          </DetailRow>
        </DetailCard>
      </DetailSection>

      <DetailSection label="action">
        <DetailCard>
          <DetailRow label="kind">
            <Badge variant="secondary">{reactor.action}</Badge>
          </DetailRow>
          <DetailRow label={TARGET_LABEL[reactor.action]}>
            {reactorTarget(reactor) ? (
              <code className="break-all text-xs font-normal">{reactorTarget(reactor)}</code>
            ) : (
              <span className="font-normal text-muted-foreground">
                every agent the event's payload matches
              </span>
            )}
          </DetailRow>
        </DetailCard>
      </DetailSection>

      <DetailSection label="args">
        {hasArgs ? (
          <DetailCode language="json">{JSON.stringify(args, null, 2)}</DetailCode>
        ) : (
          <DetailEmpty>
            no args &mdash; the event's own payload is all this reactor passes on.
          </DetailEmpty>
        )}
      </DetailSection>

      <p className="text-xs text-muted-foreground">
        created <DateTooltip date={reactor.created_at} /> &middot; updated{' '}
        <DateTooltip date={reactor.updated_at} />
      </p>
    </DetailGrid>
  )
}

export function View() {
  const { reactorId } = useParams({ strict: false })
  const { data: reactors, isPending } = useQuery(reactorsQuery())
  const reactor = reactors?.find((r) => r.id === reactorId)

  if (isPending) return <DetailSkeleton />
  if (!reactor)
    return (
      <DetailNotFound backTo="/automation" backLabel="reactors">
        reactor not found
      </DetailNotFound>
    )

  return (
    <DetailPage
      backTo="/automation"
      backLabel="reactors"
      title={reactor.name}
      badges={<Badge variant="secondary">{reactor.action}</Badge>}
      meta={[
        <>
          on <code className="text-xs">{reactorPattern(reactor)}</code>
        </>,
        reactorTarget(reactor) ? (
          <>
            &rarr; <code className="text-xs">{reactorTarget(reactor)}</code>
          </>
        ) : (
          <>&rarr; converge matching agents</>
        ),
        <>
          updated <DateTooltip date={reactor.updated_at} />
        </>,
      ]}
    >
      <ReactorDetail reactor={reactor} />
    </DetailPage>
  )
}
