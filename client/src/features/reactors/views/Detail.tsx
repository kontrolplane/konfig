import type { ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, AlertTriangle, Server, Webhook, Zap } from 'lucide-react'
import type { Reactor } from '@/lib/api/types'
import { reactorsQuery } from '@/features/reactors/queries'
import {
  actsOnNoAgent,
  deadPatternReason,
  reactorEffect,
  reactorPattern,
  targetLabel,
  unknownFunction,
  unrecognisedAction,
} from '@/features/reactors/reactor'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import { subtextClass } from '@/components/typography'
import {
  DetailCard,
  DetailCode,
  DetailEmpty,
  DetailGrid,
  DetailPage,
  DetailSection,
  DetailStates,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'

// One label/value row, on a shared key column rather than with DetailRow's flex.
//
// Why not DetailRow: its `dt` and `dd` are both flex items carrying `min-w-0`,
// so neither has an automatic minimum size and the two shrink in proportion to
// their max-content. This page holds the widest value in the console - an
// 80-character webhook url - and the label lost that division: in the desktop
// render the action card's "webhook url" came out as "webh / ook / url", three
// stacked fragments of a label the console wrote itself, with the url beside it
// wrapped to a lone "f9" on its third line.
//
// `grid-cols-kv` (index.css) is minmax(0, auto) for the label and minmax(0, 1fr)
// for the value, so the label column is exactly the width of the longest label
// and the value wraps into whatever is left. The schedules detail page - same
// DetailGrid, same kind of unbounded target - reached the same fix from the same
// render, and modules, profiles and values lay their key/value cards out this
// way already.
//
// The divider is per-row rather than DetailCard's `divide-y`, which a grid
// container does not apply to subgrid rows.
function Field({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="col-span-full grid grid-cols-subgrid items-baseline gap-x-4 border-t border-border px-4 py-2.5 text-sm first:border-t-0">
      <dt className="min-w-0 break-words text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  )
}

// A DetailCard whose rows are Fields.
function FieldCard({ children }: { children: ReactNode }) {
  return <DetailCard listClassName="grid grid-cols-kv">{children}</DetailCard>
}

// An empty category or event is a wildcard, not a missing value: the reactor
// fires on every value of that field, so spell that out instead of leaving the
// operator to read a blank cell.
//
// break-words, not the break-all this carried: a category or an event is a
// dotted identifier, and §4's treatment for a structured identifier is
// break-words plus a cap - break-all would split `file_changed` at whatever
// character the column happened to end on, and it floors min-content at one
// character, which is what collapses a column.
function PatternField({ value, wildcard }: { value: string; wildcard: string }) {
  if (!value) return <span className="font-normal text-muted-foreground">{wildcard}</span>
  return <code className="break-words text-ui font-normal">{value}</code>
}

// What the agent-scoped actions land on. Pulled out because the chain, the
// sentence and the action card all have to word it the same way: a converge or a
// run acts on the agent the matched event names, and the org-scoped event
// categories name no agent at all.
function agentHint(reactor: Reactor): string {
  return actsOnNoAgent(reactor) ? 'no agent to act on' : "the event's agent"
}

// The chain this reactor sits in, with its own values in it: which events reach
// it, the rule itself, and what it does when one does. The same three stages the
// automation hub draws generically, so the concrete rule is legible as an
// instance of the concept rather than as a fresh diagram.
function stages(reactor: Reactor): FlowStage[] {
  const effect = reactorEffect(reactor)
  const wildcard = !reactor.category && !reactor.event

  // The effect stage per action kind, with the unrecognised case answered
  // rather than defaulted. Written as a ternary on `action === 'webhook'` this
  // drew the word "converge" under any action the console did not know - on the
  // one page an operator reads to find out what a reactor will do to their fleet
  // unattended, which makes it the worst available answer.
  const last: FlowStage =
    effect.kind === 'webhook'
      ? // The url in the label, worded like run's function below, rather than as
        // the stage's hint. A stage truncates its label and its hint separately
        // and shares the width between them by content size, so the hint held a
        // 105-character url against a 7-character label and won: in the render at
        // a narrow width the chip read "we… https://hooks.kontrolplane.example/…"
        // - the action word itself reduced to two letters, on the one element on
        // the page that says what this reactor does. As the label the pair
        // degrades the way `run <function>` already does, keeping the word and as
        // much of the url as fits.
        {
          // The url is the hint, not the label. Flow's label is nowrap short
          // copy by contract (see Flow.tsx); an 80-character webhook url
          // passed as a label ran out of the panel and across the page
          // container at a 560px width. The hint is the half that wraps.
          label: 'webhook',
          hint: effect.url || 'no url set',
          icon: Webhook,
        }
      : effect.kind === 'run'
        ? {
            label: `run ${effect.function || 'no function set'}`,
            hint: agentHint(reactor),
            icon: Server,
          }
        : effect.kind === 'converge'
          ? { label: 'converge', hint: agentHint(reactor), icon: Server }
          : { label: effect.action, hint: 'not recognised', icon: AlertTriangle }

  return [
    {
      label: wildcard ? 'any fleet event' : reactorPattern(reactor),
      hint: wildcard ? undefined : 'event',
      icon: Activity,
    },
    { label: reactor.name, icon: Zap, subject: true },
    last,
  ]
}

// The diagram's accessible name.
//
// Without it the chain announced as "list, 3 items": the arrows are aria-hidden
// and every stage is a bare chip, so the one element on the page that carries
// what this reactor does had no text path at all. Built from the reactor's own
// values rather than a generic "reactor flow", because the sentence the picture
// draws is the thing somebody came here to read.
function flowLabel(reactor: Reactor): string {
  const effect = reactorEffect(reactor)
  const does =
    effect.kind === 'converge'
      ? `converges ${agentHint(reactor)}`
      : effect.kind === 'run'
        ? `runs ${effect.function || 'no function'} against ${agentHint(reactor)}`
        : effect.kind === 'webhook'
          ? `posts to ${effect.url || 'no url'}`
          : `takes its ${effect.action} action, which this console does not recognise`

  return `on ${reactorPattern(reactor)}, ${reactor.name} ${does}`
}

// The rule as one sentence. A reactor is the one object in konfig that acts with
// nobody watching, so the page says in words what it will do before it lists the
// fields it was declared with.
function Sentence({ reactor }: { reactor: Reactor }): ReactNode {
  const effect = reactorEffect(reactor)

  const trigger: ReactNode = reactor.category ? (
    reactor.event ? (
      <>
        when the fleet emits <code className="text-ui">{reactorPattern(reactor)}</code>
      </>
    ) : (
      <>
        on any <code className="text-ui">{reactor.category}</code> event
      </>
    )
  ) : reactor.event ? (
    <>
      on any <code className="text-ui">{reactor.event}</code> event, whatever its category
    </>
  ) : (
    <>on every event the fleet emits</>
  )

  // One arm per action kind, and the two "declared but incomplete" cases said in
  // words rather than as an em dash in a code span. "runs the — function" is not
  // a sentence an operator can act on; "names no function" is.
  const outcome: ReactNode =
    effect.kind === 'converge' ? (
      <>the controlplane re-converges the agent the event names, re-applying its desired state</>
    ) : effect.kind === 'run' ? (
      effect.function ? (
        <>
          the controlplane runs the <code className="text-ui">{effect.function}</code> function
          against the agent the event names
        </>
      ) : (
        <>
          the controlplane would run a function against the agent the event names, but this reactor
          names none
        </>
      )
    ) : effect.kind === 'webhook' ? (
      effect.url ? (
        <>
          the controlplane posts the event&apos;s json to{' '}
          <code className="break-words text-ui">{effect.url}</code>
        </>
      ) : (
        <>
          the controlplane would post the event&apos;s json to a webhook, but this reactor sets no
          url
        </>
      )
    ) : (
      // Never "the controlplane runs its <action> action", which was the old
      // wording: it reads as a description of an effect, and the console has no
      // idea what the effect is.
      <>
        this console does not recognise the <code className="text-ui">{effect.action}</code> action,
        so it cannot say what the controlplane does
      </>
    )

  return (
    <>
      {trigger}, {outcome}.
    </>
  )
}

// The things that can be wrong with a reactor, in one shape rather than three
// copies of the same flex row.
//
// `tone` is the distinction that matters, and it is carried by the sentence as
// well as the colour: destructive is "this will never do anything" (a pattern
// konfig cannot emit, a function it cannot dispatch), warning is "it may well
// work and this console cannot tell you what it does" (an action from a newer
// controlplane, an org-scoped category with no agent in it).
function Warning({ tone, children }: { tone: 'warning' | 'destructive'; children: ReactNode }) {
  return (
    <p
      className={cn(
        'mt-2 flex items-baseline gap-1.5',
        tone === 'warning' ? 'text-warning' : 'text-destructive',
      )}
    >
      <AlertTriangle aria-hidden className="size-3.5 shrink-0 translate-y-0.5" />
      <span>{children}</span>
    </p>
  )
}

// What the action card's second row shows. Four answers, because an empty target
// is four different facts: converge has none by design, run and webhook are
// each missing the one they need, and an unrecognised action has none this
// console can name.
function TargetValue({ reactor }: { reactor: Reactor }) {
  const effect = reactorEffect(reactor)

  if (effect.kind === 'converge')
    // A converge names no target of its own: the event does, by naming the
    // agent it came from.
    return <span className="font-normal text-muted-foreground">the agent the event names</span>

  if (effect.kind === 'unknown')
    return <span className="font-normal text-warning">this console cannot say</span>

  const target = effect.kind === 'run' ? effect.function : effect.url
  if (!target) return <span className="font-normal text-muted-foreground">not set</span>

  // break-words, not break-all. Both of these are structured: a url breaks at
  // its slashes and a function name at its dots, so break-words keeps the value
  // readable in pieces an operator can recognise, and the render showed what
  // break-all cost - the url wrapped mid-path into `...T04A9KQ2N / 7/B07XG...`
  // with a stranded `f9` on the last line, and its one-character min-content
  // starved the label beside it. The cap the comment it replaces was reaching
  // for is the Field grid's value track (minmax(0, 1fr)), not word-break.
  return <code className="break-words text-ui font-normal">{target}</code>
}

function ReactorDetail({ reactor }: { reactor: Reactor }) {
  const args = reactor.args ?? {}
  const hasArgs = Object.keys(args).length > 0
  const effect = reactorEffect(reactor)
  const debounced = effect.kind === 'converge' || effect.kind === 'run'

  // Computed once rather than called twice per warning: each of these walks the
  // generated event catalogue, and the condition and the message were the same
  // call written out again.
  const dead = deadPatternReason(reactor)
  const badFunction = unknownFunction(reactor)
  const badAction = unrecognisedAction(reactor)

  return (
    <div className="space-y-6">
      <FlowPanel stages={stages(reactor)} label={flowLabel(reactor)} docs="events">
        <p>
          <Sentence reactor={reactor} />{' '}
          {debounced && (
            <>
              converge and run are debounced per reactor and agent, so a rule that reacts to its own
              result cannot spin into a loop.{' '}
            </>
          )}
          <Link to="/events" className="prose-link">
            watch the event stream
          </Link>{' '}
          to see what is reaching it.
        </p>

        {/* An action this build has never heard of. First, because it is the one
            problem that makes every other reading on the page provisional: the
            sentence above, the chain beside it and the action card below can all
            only say what they do not know. */}
        {badAction && <Warning tone="warning">{badAction}</Warning>}

        {/* A valid rule that can never do anything is not an error the sync
            reports, so the console is the only place it can be caught: config,
            schedule, and orchestration events are about the organisation and
            carry no agent for a converge or run to land on. */}
        {actsOnNoAgent(reactor) && (
          <Warning tone="warning">
            <code className="text-ui">{reactor.category}</code> events are about the organisation,
            not an agent, so this {reactor.action} has nothing to act on. a webhook action is the
            one that fits this category.
          </Warning>
        )}

        {/* The quietest way to write dead config: a pattern naming an event
            konfig can never publish parses, syncs, and matches nothing forever
            with no failure anywhere to notice. `konfig validate` refuses it at
            author time; this catches the reactor that predates the check. */}
        {dead && <Warning tone="destructive">this reactor can never fire. {dead}</Warning>}

        {badFunction && (
          <Warning tone="destructive">
            this reactor matches, but cannot dispatch. {badFunction}
          </Warning>
        )}
      </FlowPanel>

      <DetailGrid>
        <DetailSection label="trigger">
          <FieldCard>
            <Field label="category">
              <PatternField value={reactor.category} wildcard="any category" />
            </Field>
            <Field label="event">
              <PatternField value={reactor.event} wildcard="any event" />
            </Field>
            <Field label="pattern">
              <code className="break-words text-ui font-normal">{reactorPattern(reactor)}</code>
            </Field>
          </FieldCard>
        </DetailSection>

        <DetailSection label="action">
          <FieldCard>
            <Field label="kind">
              {/* data-verbatim and the warning variant for the same reason as
                  the list's badge: index.css lowercases every badge as chrome,
                  this one holds a string the controlplane chose, and an action
                  the console does not understand must not look as settled as a
                  converge. */}
              {/* shape="block" with wrap-anywhere, as in the list: an action
                  from a newer controlplane is an unbounded wire token, and a
                  pill is nowrap with overflow-hidden. */}
              <Badge
                data-verbatim
                shape={badAction ? 'block' : 'pill'}
                variant={badAction ? 'warning' : 'secondary'}
                className={badAction ? 'wrap-anywhere' : undefined}
              >
                {reactor.action}
              </Badge>
            </Field>
            <Field label={targetLabel(reactor.action)}>
              <TargetValue reactor={reactor} />
            </Field>
          </FieldCard>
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

      <p className={subtextClass}>
        created <DateTooltip date={reactor.created_at} /> &middot; updated{' '}
        <DateTooltip date={reactor.updated_at} />
      </p>
    </div>
  )
}

// The meta strip's middle fact: where firing lands. Dropped entirely (a falsy
// entry, which DetailPage filters out) when there is nothing true to say - a run
// or webhook missing its target, or an action the console cannot describe. The
// badge beside the title already carries the action, and the panel below says
// what is wrong with it; guessing here is what put "converge the event's agent"
// under reactors that do no such thing.
function effectFact(reactor: Reactor): ReactNode {
  const effect = reactorEffect(reactor)

  if (effect.kind === 'converge') return <>&rarr; converge the event&apos;s agent</>
  if (effect.kind === 'unknown') return null

  const target = effect.kind === 'run' ? effect.function : effect.url
  if (!target) return null

  // wrap-anywhere, not break-words. The meta strip wraps each fact in an
  // `inline-flex min-w-0 break-words` div (components/Detail), but the value
  // inside is an anonymous flex item whose automatic minimum size is its
  // min-content - and `overflow-wrap: break-word` leaves min-content at the
  // whole token for a url with no break opportunity in it. So it could not
  // shrink: in the 560px render this 80-character url ran straight off the right
  // of the page container, past the frame. `anywhere` is the one value that
  // lowers min-content, and it still breaks only where it has to - at a laptop
  // width the url renders on one unbroken line.
  return (
    <>
      &rarr; <code className="wrap-anywhere text-ui">{target}</code>
    </>
  )
}

// The four readings of this page, in the one order that is honest.
//
// They were re-typed here, and two of the three were wrong in a way a visual
// review does not catch. The error branch hand-built its own Card with its own
// wording and a hand-typed `underline underline-offset-4` (which is what
// `prose-link` exists for), so a failed fetch neither read as the console's
// error panel nor got DetailError's sentence about the controlplane. And the
// loading branch swapped the whole page for a bare DetailSkeleton, which takes
// the back link with it: an operator watching a slow controlplane had nowhere to
// go but the browser's back button.
//
// `layout="grid"` because the body is a DetailGrid of equal tiles. DetailSkeleton's
// default is the two-column DetailColumns shape, so this page visibly redrew -
// from a wide column beside a narrow aside into three tiles - on the frame its
// data landed, and a layout jump on a page somebody is clicking through is a
// click that lands on the wrong thing.
//
// notFoundHint is left at DetailNotFound's default, the git-source reason, and
// here that default is exactly right: a reactor exists only because a konfig.hcl
// declares one, and nothing in the console or over the api can create or delete
// one. An agent is the page that has to override it.
export function View() {
  const { reactorId } = useParams({ strict: false })
  const { data: reactors, isPending, isError } = useQuery(reactorsQuery())

  return (
    <DetailStates
      isPending={isPending}
      isError={isError}
      entity={reactors?.find((r) => r.id === reactorId)}
      subject="reactor"
      backTo="/automation"
      backLabel="reactors"
      layout="grid"
    >
      {(reactor) => (
        <DetailPage
          backTo="/automation"
          backLabel="reactors"
          subject="reactor"
          title={reactor.name}
          badges={
            <Badge data-verbatim variant={unrecognisedAction(reactor) ? 'warning' : 'secondary'}>
              {reactor.action}
            </Badge>
          }
          meta={[
            <>
              on <code className="break-words text-ui">{reactorPattern(reactor)}</code>
            </>,
            effectFact(reactor),
            <>
              updated <DateTooltip date={reactor.updated_at} />
            </>,
          ]}
        >
          <ReactorDetail reactor={reactor} />
        </DetailPage>
      )}
    </DetailStates>
  )
}
