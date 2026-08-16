import type { ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, AlertTriangle, Server, Webhook, Zap } from 'lucide-react'
import type { Reactor } from '@/lib/api/types'
import { reactorsQuery } from '@/lib/queries/reactors'
import {
  actsOnNoAgent,
  deadPatternReason,
  reactorPattern,
  reactorTarget,
  unknownFunction,
} from '@/lib/reactor'
import { DateTooltip } from '@/components/DateTooltip'
import { FlowPanel, type FlowStage } from '@/components/Flow'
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
import { Card } from '@/components/ui/card'

// What the action's target row is called, per action kind. The controlplane
// carries the action as a plain string, so a repo declaring an action this
// console does not know about still gets a labelled row rather than a blank one.
function targetLabel(action: string): string {
  if (action === 'converge') return 'converges'
  if (action === 'run') return 'function'
  if (action === 'webhook') return 'webhook url'
  return 'target'
}

// An empty category or event is a wildcard, not a missing value: the reactor
// fires on every value of that field, so spell that out instead of leaving the
// operator to read a blank cell.
function PatternField({ value, wildcard }: { value: string; wildcard: string }) {
  if (!value) return <span className="font-normal text-muted-foreground">{wildcard}</span>
  return <code className="break-all text-xs font-normal">{value}</code>
}

// The chain this reactor sits in, with its own values in it: which events reach
// it, the rule itself, and what it does when one does. The same three stages the
// automation hub draws generically, so the concrete rule is legible as an
// instance of the concept rather than as a fresh diagram.
function stages(reactor: Reactor): FlowStage[] {
  const target = reactorTarget(reactor)
  const wildcard = !reactor.category && !reactor.event

  const effect: FlowStage =
    reactor.action === 'webhook'
      ? { label: 'webhook', hint: target || 'no url set', icon: Webhook }
      : {
          label: reactor.action === 'run' ? `run ${target || 'no function set'}` : 'converge',
          hint: actsOnNoAgent(reactor) ? 'no agent to act on' : "the event's agent",
          icon: Server,
        }

  return [
    {
      label: wildcard ? 'any fleet event' : reactorPattern(reactor),
      hint: wildcard ? undefined : 'event',
      icon: Activity,
    },
    { label: reactor.name, icon: Zap, subject: true },
    effect,
  ]
}

// The rule as one sentence. A reactor is the one object in konfig that acts with
// nobody watching, so the page says in words what it will do before it lists the
// fields it was declared with.
function Sentence({ reactor }: { reactor: Reactor }): ReactNode {
  const target = reactorTarget(reactor)

  const trigger: ReactNode = reactor.category ? (
    reactor.event ? (
      <>
        when the fleet emits <code className="text-xs">{reactorPattern(reactor)}</code>
      </>
    ) : (
      <>
        on any <code className="text-xs">{reactor.category}</code> event
      </>
    )
  ) : reactor.event ? (
    <>
      on any <code className="text-xs">{reactor.event}</code> event, whatever its category
    </>
  ) : (
    <>on every event the fleet emits</>
  )

  const effect: ReactNode =
    reactor.action === 'converge' ? (
      <>the controlplane re-converges the agent the event names, re-applying its desired state</>
    ) : reactor.action === 'run' ? (
      <>
        the controlplane runs the <code className="text-xs">{target || '—'}</code> function against
        the agent the event names
      </>
    ) : reactor.action === 'webhook' ? (
      <>
        the controlplane posts the event&apos;s json to{' '}
        <code className="break-all text-xs">{target || '—'}</code>
      </>
    ) : (
      <>
        the controlplane runs its <code className="text-xs">{reactor.action}</code> action
      </>
    )

  return (
    <>
      {trigger}, {effect}.
    </>
  )
}

function ReactorDetail({ reactor }: { reactor: Reactor }) {
  const args = reactor.args ?? {}
  const hasArgs = Object.keys(args).length > 0
  const target = reactorTarget(reactor)
  const debounced = reactor.action === 'converge' || reactor.action === 'run'

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(reactor)}>
        <p>
          <Sentence reactor={reactor} />{' '}
          {debounced && (
            <>
              converge and run are debounced per reactor and agent, so a rule that reacts to its own
              result cannot spin into a loop.{' '}
            </>
          )}
          <Link to="/events" className="underline underline-offset-4 hover:text-foreground">
            watch the event stream
          </Link>{' '}
          to see what is reaching it.
        </p>

        {/* A valid rule that can never do anything is not an error the sync
            reports, so the console is the only place it can be caught: config,
            schedule, and orchestration events are about the organisation and
            carry no agent for a converge or run to land on. */}
        {actsOnNoAgent(reactor) && (
          <p className="mt-2 flex items-baseline gap-1.5 text-warning">
            <AlertTriangle aria-hidden className="size-3.5 shrink-0 translate-y-0.5" />
            <span>
              <code className="text-xs">{reactor.category}</code> events are about the organisation,
              not an agent, so this {reactor.action} has nothing to act on. a webhook action is the
              one that fits this category.
            </span>
          </p>
        )}

        {/* The quietest way to write dead config: a pattern naming an event
            konfig can never publish parses, syncs, and matches nothing forever
            with no failure anywhere to notice. `konfig validate` refuses it at
            author time; this catches the reactor that predates the check. */}
        {deadPatternReason(reactor) && (
          <p className="mt-2 flex items-baseline gap-1.5 text-destructive">
            <AlertTriangle aria-hidden className="size-3.5 shrink-0 translate-y-0.5" />
            <span>
              this reactor can never fire. {deadPatternReason(reactor)}
            </span>
          </p>
        )}

        {unknownFunction(reactor) && (
          <p className="mt-2 flex items-baseline gap-1.5 text-destructive">
            <AlertTriangle aria-hidden className="size-3.5 shrink-0 translate-y-0.5" />
            <span>
              this reactor matches, but cannot dispatch. {unknownFunction(reactor)}
            </span>
          </p>
        )}
      </FlowPanel>

      <DetailGrid>
        <DetailSection label="trigger">
          <DetailCard>
            <DetailRow label="category">
              <PatternField value={reactor.category} wildcard="any category" />
            </DetailRow>
            <DetailRow label="event">
              <PatternField value={reactor.event} wildcard="any event" />
            </DetailRow>
            <DetailRow label="pattern">
              <code className="break-all text-xs font-normal">{reactorPattern(reactor)}</code>
            </DetailRow>
          </DetailCard>
        </DetailSection>

        <DetailSection label="action">
          <DetailCard>
            <DetailRow label="kind">
              <Badge variant="secondary">{reactor.action}</Badge>
            </DetailRow>
            <DetailRow label={targetLabel(reactor.action)}>
              {target ? (
                <code className="break-all text-xs font-normal">{target}</code>
              ) : reactor.action === 'converge' ? (
                // A converge names no target of its own: the event does, by
                // naming the agent it came from.
                <span className="font-normal text-muted-foreground">the agent the event names</span>
              ) : (
                <span className="font-normal text-muted-foreground">not set</span>
              )}
            </DetailRow>
          </DetailCard>
        </DetailSection>

        <DetailSection label="args">
          {hasArgs ? (
            <DetailCode language="json">{JSON.stringify(args, null, 2)}</DetailCode>
          ) : (
            <DetailEmpty>
              no args: the event's own payload is all this reactor passes on.
            </DetailEmpty>
          )}
        </DetailSection>
      </DetailGrid>

      <p className="text-xs text-muted-foreground">
        created <DateTooltip date={reactor.created_at} /> &middot; updated{' '}
        <DateTooltip date={reactor.updated_at} />
      </p>
    </div>
  )
}

export function View() {
  const { reactorId } = useParams({ strict: false })
  const { data: reactors, isPending, isError } = useQuery(reactorsQuery())
  const reactor = reactors?.find((r) => r.id === reactorId)

  if (isPending) return <DetailSkeleton />
  // A failed sync list must not be reported as a deleted reactor: the operator
  // would go looking in the git repo for something that is still declared there.
  if (isError)
    return (
      <Card className="flex flex-col items-center gap-2 py-16 text-center">
        <p className="font-medium">reactors could not be loaded</p>
        <p className="text-sm text-muted-foreground">
          the request to the controlplane failed.{' '}
          <Link to="/automation" className="underline underline-offset-4">
            back to reactors
          </Link>
        </p>
      </Card>
    )
  if (!reactor)
    return (
      <DetailNotFound backTo="/automation" backLabel="reactors">
        reactor not found
      </DetailNotFound>
    )

  const target = reactorTarget(reactor)

  return (
    <DetailPage
      backTo="/automation"
      backLabel="reactors"
      title={reactor.name}
      badges={<Badge variant="secondary">{reactor.action}</Badge>}
      meta={[
        <>
          on <code className="break-all text-xs">{reactorPattern(reactor)}</code>
        </>,
        target ? (
          <>
            &rarr; <code className="break-all text-xs">{target}</code>
          </>
        ) : (
          reactor.action === 'converge' && <>&rarr; converge the event's agent</>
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
