import { memo, useCallback, useMemo, type ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  History,
  ListOrdered,
  Terminal,
  Workflow,
} from 'lucide-react'
import type {
  Agent,
  Orchestration,
  OrchestrationRun,
  Requirement,
  Schedule,
  SelectorOperator,
  Step,
} from '@/lib/api/types'
import { orchestrationRunsQuery, orchestrationsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { agentsQuery } from '@/features/agents/queries'
// The closed set of functions konfig can dispatch, generated from the Go source
// and held in step with it by a test there. Imported from the reactors feature
// rather than re-listed here: a second copy of a closed set is the thing that
// drifts, and it is the same catalogue the reactor page checks its own function
// against - see the note on StepFunction below for why a step needs the check.
import { FLEET_FUNCTIONS } from '@/features/reactors/reactor'
import { matchesSelector, selectorSummary } from '@/lib/selector'
import { describeCron } from '@/features/schedules/cron'
import { cn } from '@/lib/utils'
import { subtextClass } from '@/components/typography'
import { DateTooltip } from '@/components/DateTooltip'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import { RunStatusBadge } from '@/components/StatusBadge'
import {
  DetailColumns,
  DetailEmpty,
  DetailPage,
  DetailSection,
  DetailStates,
} from '@/components/Detail'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { PanelError } from '@/components/PanelStates'

// The most recent runs shown on the detail page; the runs list has the rest.
const RECENT_RUNS = 5

// A neighbouring query reduced to the three things a panel on this page has to
// branch on.
//
// Passed down rather than re-read with useQuery inside each step row: a dozen
// step rows each mounting their own observer on the fleet is a dozen
// subscriptions to one cache entry for one identical answer. More to the point,
// it forces every panel to carry all three readings - this page reads four
// queries, so partial failure is the normal case here rather than an edge, and
// a panel that only sees `data` renders "there are none" for "we could not ask".
//
// `retry` and `retrying` are the failed reading's way out: the panel's own
// refetch, and whether it is in flight. `retrying` is only ever true while the
// panel is failed - see the page below - so a routine poll starting and
// finishing does not hand every memoised panel consumer a new object.
type Panel<T> = {
  items: T[]
  pending: boolean
  failed: boolean
  retry?: () => void
  retrying?: boolean
}

// One agent as the fan-out count needs it: its facts, and nothing else.
//
// The fleet query polls every 10s and every answer carries a fresh heartbeat
// for somebody, so the raw Agent[] is a new array on nearly every tick even
// when no agent's facts moved - and each new array re-ran every step's
// selector over the whole fleet (steps x agents predicate calls on a fleet of
// thousands). Selecting the facts out lets React Query's structural sharing
// hand back the *same* array whenever the facts are unchanged, so a heartbeat
// poll no longer re-renders this page at all.
type Facts = Record<string, string>

const NO_FACTS: Facts = {}

// Module scope, so React Query sees one select function for the life of the
// app and memoises its result against the query data rather than re-running
// it on every render.
function selectFleetFacts(agents: Agent[]): Facts[] {
  return agents.map((agent) => agent.facts ?? NO_FACTS)
}

// One stable empty list for a selector or a `require` that arrives as null, so
// the memoised fan-out below is not invalidated by a fresh `[]` each render.
const NONE: never[] = []

// The status badge is the shared RunStatusBadge. This file held a fourth copy of
// the console's status-to-variant map, and it was the copy that read *everything
// it did not recognise* as a failure: `if succeeded … if running … return
// 'error'`. Total over today's three-value union, and a lie the day the
// controlplane learns a fourth word - `cancelled` would have gone out under the
// red pill of a failed deploy.

// The line a panel shows while its query is still in flight, instead of the
// sentence it will show if the answer comes back empty.
//
// aria-busy on the card whose content is being swapped, and the noun said once
// as plain sr-only text rather than as a role="status" live region: this page
// draws two of these at once and a skeleton inside every step row besides, and
// several live regions announcing in turn is the noise §2 exists to stop. That
// is the same call InventoryRow makes for the source page's seven rows.
function PanelLoading({ label }: { label: string }) {
  return (
    <Card aria-busy className="gap-2 p-4">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-4 w-24" />
      <span className="sr-only">loading {label}</span>
    </Card>
  )
}

// The things that can be wrong with a step, in one shape.
//
// `tone` is the distinction, and it is carried by the sentence as well as by the
// colour: destructive is "this cannot do what it says" (a gate on a step that
// does not exist, a step with no function), warning is "it may well work and
// this console cannot tell you what it does" (a function or a health gate from a
// newer controlplane).
//
// A local copy of the same component features/reactors/views/Detail.tsx defines
// for the same job, because it is not exported and this file may not edit that
// one; it wants promoting to a shared primitive.
function StepWarning({ tone, children }: { tone: 'warning' | 'destructive'; children: ReactNode }) {
  return (
    <p
      className={cn(
        'mt-2 flex items-baseline gap-1.5 text-2xs',
        tone === 'warning' ? 'text-warning' : 'text-destructive',
      )}
    >
      <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}

// One labelled fact inside a step, on the step's own wrapping definition list.
function StepFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      {/* whitespace-nowrap: every label here is a word or two this page wrote
          ("health gate", "only after"), and §4 gives those nowrap. Without it
          the narrow column broke them across two lines beside their own value -
          the render showed "health / gate" and "only / after", which reads as
          two facts rather than one - while the value next to them had room to
          spare. */}
      <dt className={cn(subtextClass, 'whitespace-nowrap')}>{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  )
}

// What the step runs, and whether this console knows what that is.
//
// `Step.function` is a Go `string`, not a union: the controlplane dispatches
// from a closed set (ping, command, package, service, file, converge, query,
// reboot) but the wire carries whatever the repo declared. Rendered as plain
// code, a function from a newer controlplane looks exactly like `converge` -
// and a step the console does not understand, displayed as one it does, is a
// lie about what is about to happen to production. So the unrecognised case
// says so, in the same words the reactor page uses for the same fact.
//
// An empty function is the other end of it and is destructive rather than
// warning: there is nothing to dispatch, so the step can only ever fail.
function StepFunction({ fn }: { fn: string }) {
  if (!fn)
    return (
      <>
        <span className="text-destructive">no function set</span>
        <StepWarning tone="destructive">
          this step names no function, so there is nothing for the controlplane to dispatch.
        </StepWarning>
      </>
    )

  return (
    <>
      {/* break-words, not break-all (§4). A fully-qualified function name is a
          structured identifier, and break-all puts its min-content at one
          character - which in this step card's `flex-wrap` definition list
          tells the browser the `runs` fact may be six pixels wide. The rendered
          difference on the token itself is nil (CSS offers no break at a `.` or
          a `_`, so either rule splits it at the margin when it genuinely does
          not fit), and the difference in what the fact can claim is the whole
          reason the rule exists. data-verbatim is not needed on a <code>:
          index.css exempts code from the lowercase rule. */}
      <code className="break-words text-ui">{fn}</code>
      {!FLEET_FUNCTIONS.includes(fn) && (
        <StepWarning tone="warning">
          this console does not know a &quot;{fn}&quot; function, so it cannot say what this step
          does to the agents it matches. the ones it knows are: {FLEET_FUNCTIONS.join(', ')}.
        </StepWarning>
      )}
    </>
  )
}

// The operators that compare a fact against a value, as opposed to `exists`
// (which compares against nothing) and `in` (which carries a list).
const VALUE_OPERATORS: SelectorOperator[] = ['equals', 'not_equals', 'matches']

// Whether any requirement is comparing against the empty string without saying
// so.
//
// pkg/types.Requirement tags `value` omitempty, so a requirement written against
// an empty value (`env == ""`) marshals with the field *absent* and reaches the
// console as undefined - and lib/selector.ts normalises it back to Go's zero
// value, because that is what the controlplane compares against. What
// requirementPredicate then renders is a bare "equals" with nothing after it,
// which reads as a half-written rule or as "any value". Neither is what will
// happen, so the comparison is named rather than left to be inferred.
function comparesAgainstEmpty(requirements: Requirement[]): boolean {
  return requirements.some((r) => VALUE_OPERATORS.includes(r.operator) && r.value === undefined)
}

// What this step lands on, which is the one reading on the page that has to be
// unmistakable.
//
// selectorSummary answers "all agents" for a selector with no requirements, and
// that is exactly what the controlplane does with one - but rendered as muted
// code beside the function name it looked like a narrowing rule like any other.
// For a step that rolling-restarts a tier, "every agent in the organisation" is
// the widest blast radius this object can express, so it takes a warning badge
// and the word "every" rather than a grey line of text.
//
// A selector that arrives absent altogether is the same claim server-side -
// nothing narrows anything - and gets the same badge. The generated type says it
// cannot happen; selectorSummary throws if it does, which would take the whole
// page rather than one row.
function StepTarget({ requirements }: { requirements: Requirement[] }) {
  if (requirements.length === 0)
    return (
      <Badge variant="warning">
        <AlertTriangle aria-hidden />
        every agent
      </Badge>
    )

  return (
    <>
      {/* break-words, not break-all, and this is the reading break-all visibly
          damaged: the summary is a sentence of comma-separated requirements, so
          it is full of break opportunities, and break-all ignored every one of
          them. The desktop render broke `eu-central-1` as "eu-centr / al-1" and
          the 560px one broke the word `equals` as "equ / als" with a space
          sitting four characters to the left. break-words only splits a token
          that cannot fit on a line of its own (§4). */}
      <code className="break-words text-ui text-muted-foreground">
        {selectorSummary({ requirements })}
      </code>
      {comparesAgainstEmpty(requirements) && (
        <StepWarning tone="warning">
          a requirement here carries no value, which the controlplane reads as the empty string
          rather than as any value.
        </StepWarning>
      )}
    </>
  )
}

// How many agents this step reaches right now, and the two other things this
// fact can be.
//
// The fan-out is its own fact rather than a second value of the selector: an
// operator reading "0 agents" has to know it is a count of the fleet the step
// reaches at this moment, not a property of the declaration. It was hidden
// outright unless the fleet query had succeeded, which collapsed "still asking"
// and "could not ask" into the row simply not being there - and on a page whose
// whole job is blast radius, a missing blast radius reads as a small one.
function StepFanout({ requirements, fleet }: { requirements: Requirement[]; fleet: Panel<Facts> }) {
  // The one O(fleet) piece of work on the page, so it runs only when the
  // selector or the fleet's facts actually change - not when a runs poll or a
  // schedules refetch re-renders the page around it. A count rather than
  // agentsMatching's filtered array: nothing here reads which agents matched,
  // and allocating a thousand-element array to take its length is waste.
  const matched = useMemo(() => {
    if (fleet.pending || fleet.failed) return 0
    const selector = { requirements }
    let count = 0
    for (const facts of fleet.items) if (matchesSelector(selector, facts)) count++
    return count
  }, [requirements, fleet])

  if (fleet.pending) return <Skeleton className="h-5 w-24" />
  if (fleet.failed) return <span className={subtextClass}>fleet unavailable</span>

  if (matched === 0)
    return (
      <Badge variant="warning">
        <AlertTriangle aria-hidden />0 agents
      </Badge>
    )

  return (
    <span className={cn(subtextClass, 'tabular-nums')}>
      {matched} agent{matched === 1 ? '' : 's'}
    </span>
  )
}

// The two things a health gate can wait for (pkg/types WaitForOnline /
// WaitForConverged). `Wait.For` is a Go string, so a third value is a value this
// console cannot read rather than one it can ignore.
const WAIT_TARGETS = ['online', 'converged']

// The step's health gate: after each wave the engine holds until the hosts it
// just touched are healthy again.
//
// This page did not show it at all, which is the most consequential omission on
// it. A batch already stops a fleet acting all at once, but a wave that has
// *returned* is not a wave that is *healthy* - a host that took a reboot answers
// its task and then goes away - so a batched step with no gate dispatches the
// next wave on the strength of that answer, which is how every replica ends up
// down in the same minute. An operator reading a rolling restart has to be able
// to tell those two apart, and before this they rendered identically.
function StepGate({ wait, batched }: { wait: Step['wait']; batched: boolean }) {
  if (!wait?.for)
    return (
      <>
        <span className={subtextClass}>none</span>
        {/* Only worth saying where there is more than one wave: with a single
            wave the gate holds before the next step rather than between waves,
            which the section's own prose already covers. */}
        {batched && (
          <StepWarning tone="warning">
            the next wave dispatches as soon as this one returns, which is not the same as this one
            being healthy again.
          </StepWarning>
        )}
      </>
    )

  return (
    <>
      <span className={subtextClass}>
        {/* The value, not a word of ours standing in for it: an unrecognised
            target still has to reach the operator verbatim, because it is the
            only clue to what the controlplane will actually hold for. */}
        {/* break-words: a wait target is a hyphenated word
            (`scrape-target-healthy`), so break-all would split it mid-syllable
            while a `-` was available (§4). */}
        <code className="break-words text-ui">{wait.for}</code>
        {wait.timeout ? (
          <>
            , up to <span className="tabular-nums">{wait.timeout}</span>
          </>
        ) : (
          // Absent is not "no limit": the engine substitutes its own default, so
          // saying nothing here would leave the operator to infer the wrong one
          // of those two.
          <>, up to the engine&apos;s default</>
        )}
      </span>
      {!WAIT_TARGETS.includes(wait.for) && (
        <StepWarning tone="warning">
          this console does not know a &quot;{wait.for}&quot; health gate, so it cannot say what
          this step waits for. the ones it knows are: {WAIT_TARGETS.join(' and ')}.
        </StepWarning>
      )}
    </>
  )
}

// The gate that orders the flow: the earlier steps that must have succeeded
// before this one starts.
//
// Spelled out as a labelled list of step names rather than as one badge, which
// would clip a long chain. The two notes are the dead-config readings, and they
// are specific to an ordered document: `require` is documented against *earlier*
// steps, so a gate naming a step that does not exist, or one that runs after
// this one, is a gate that can never be satisfied - the step is skipped on every
// run, forever, with nothing failing anywhere to notice. `konfig validate`
// refuses it at author time; this catches the orchestration that predates the
// check.
function StepRequires({
  requires,
  declared,
  earlier,
}: {
  requires: string[]
  declared: Set<string>
  earlier: Set<string>
}) {
  const missing = requires.filter((name) => !declared.has(name))
  const later = requires.filter((name) => declared.has(name) && !earlier.has(name))
  const broken = new Set([...missing, ...later])

  return (
    <>
      <ul role="list" className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {requires.map((name) => (
          <li key={name} className="min-w-0">
            {/* break-words: a step name breaks at every `-`, and break-all cut
                `drain-edge-connections-eu-central-1` as "…eu-centr / al-1" in
                the render with a hyphen one character to the left. */}
            <code className={cn('break-words text-ui', broken.has(name) && 'text-destructive')}>
              {name}
            </code>
          </li>
        ))}
      </ul>
      {missing.length > 0 && (
        <StepWarning tone="destructive">
          this orchestration declares no step named {missing.join(', ')}, so this gate can never be
          satisfied and the step is skipped on every run.
        </StepWarning>
      )}
      {later.length > 0 && (
        <StepWarning tone="destructive">
          {later.join(', ')} {later.length === 1 ? 'runs' : 'run'} after this step, so this gate can
          never be satisfied and the step is skipped on every run.
        </StepWarning>
      )}
    </>
  )
}

// One step of the workflow: its place in the order, what it runs, where, how
// wide, what it waits for, and what gates it. Laid out as a row on a numbered
// rail rather than as a tile in a grid, because the order is the object: two
// steps side by side left an operator inferring the sequence from reading
// direction alone.
//
// memo because every prop is stable across a re-render that does not touch
// this step: the step itself comes out of React Query's structural sharing, the
// two name sets and the fleet panel are memoised by the page, and index and
// total are numbers. The runs query polls every 5s while anything is live, and
// without this each tick re-rendered every row - and re-ran its fan-out.
const StepRow = memo(function StepRow({
  step,
  index,
  total,
  declared,
  earlier,
  fleet,
}: {
  step: Step
  index: number
  total: number
  // Every step name in the orchestration, and the ones declared before this
  // step, for the `require` gate's two dead-config readings.
  declared: Set<string>
  earlier: Set<string>
  fleet: Panel<Facts>
}) {
  // Normalised once here rather than at three call sites below. A selector with
  // no requirements arrives from Go as `null` rather than as an empty list (see
  // lib/selector.ts), and the whole `selector` object is one generated-type
  // promise away from being absent too - and `selectorSummary` throws on that,
  // which would take the page rather than the row.
  const requirements = step.selector?.requirements ?? NONE
  const requires = step.require ?? NONE
  const last = index === total - 1

  return (
    <li className="flex gap-3">
      {/* The rail: the step's number, and the line to the step that follows it.
          Both are decoration. The number duplicates the position the sr-only
          line below states outright, and the position is the fact - relying on
          the ol's own implicit numbering was the rejected alternative, because
          Tailwind's preflight strips the list markers and Safari then drops the
          list semantics that carry it (the same reason Flow.tsx spells out
          role="list"). "step 2 of 5" said once, in the one order the
          controlplane will run them in, is what a screen-reader user needs here:
          restarting the web tier before the database migration is the failure
          the ordering exists to prevent. */}
      <div aria-hidden className="flex flex-col items-center">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-medium tabular-nums text-muted-foreground">
          {index + 1}
        </span>
        {!last && <span className="mt-1 w-px flex-1 bg-border" />}
      </div>

      <div className={cn('min-w-0 flex-1', !last && 'pb-3')}>
        <div className="rounded-xl bg-muted/20 p-3 ring-1 ring-foreground/10">
          <div className="flex flex-wrap items-center gap-2">
            <span className="sr-only">
              step {index + 1} of {total}:
            </span>
            {/* data-verbatim because a step name is data the repo owns and
                index.css lowercases every heading as chrome - "Migrate-DB"
                reached the operator as "migrate-db", which is not the name the
                `require` gates below are written against. h3 because the page's
                h1 is the orchestration and the section's h2 is "steps"; the
                level is not skipped.

                break-words rather than `truncate`, which is what was here: this
                heading is the only place the page names the step, so a clipped
                tail leaves nothing to recover it from - no tooltip, no copy.
                Rendered with a 71-character name it read
                "migrate-database-schema-and-seed-refer…", and the `require`
                gates further down are written against the whole string.
                min-w-32 is §4's floor beside it, and it is what makes the
                continue-on-failure badge drop to the next line instead of
                squeezing the name to a column of fragments. */}
            <h3 data-verbatim className="min-w-32 break-words text-sm font-medium">
              {step.name}
            </h3>
            {step.continue_on_failure && <Badge variant="secondary">continue-on-failure</Badge>}
          </div>

          <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <StepFact label="runs">
              <StepFunction fn={step.function} />
            </StepFact>

            <StepFact label="on">
              <StepTarget requirements={requirements} />
            </StepFact>

            <StepFact label="matches">
              <StepFanout requirements={requirements} fleet={fleet} />
            </StepFact>

            {/* Stated even when absent, which is the change here. A step with no
                batch touches everything its selector matches at once, and that
                was shown by showing nothing - so the operator was left to infer
                a default, and the safe-looking inference (a rolling wave) is the
                wrong one. */}
            <StepFact label="rollout">
              {step.batch ? (
                // data-verbatim because the batch is the repo's own string
                // ("25%", "5") and this span sits in no lowercasing selector
                // today - but it is one refactor into a badge away from one.
                <span data-verbatim className={cn(subtextClass, 'tabular-nums')}>
                  {step.batch} at a time
                </span>
              ) : (
                <span className={subtextClass}>all at once</span>
              )}
            </StepFact>

            <StepFact label="health gate">
              <StepGate wait={step.wait} batched={Boolean(step.batch)} />
            </StepFact>

            {/* Absent is genuinely nothing to show: a step with no `require`
                carries no gate of its own beyond the order, which the section's
                prose states once for all of them. */}
            {requires.length > 0 && (
              <StepFact label="only after">
                <StepRequires requires={requires} declared={declared} earlier={earlier} />
              </StepFact>
            )}
          </dl>
        </div>
      </div>
    </li>
  )
})

// The chain this orchestration sits in: what starts it, the workflow itself, the
// steps, and the run it leaves behind. The trigger stage names the schedules
// that fire it where there are any, since that relation is otherwise only
// visible from the schedule's own page.
//
// It takes the schedules panel rather than a list, because "no schedule fires
// this, so it must be the cli" is only true once the schedules have been read.
// Drawn from an empty list while the query was in flight or had failed, the
// first stage of the page's own mechanism diagram asserted a trigger nobody had
// checked.
function stages(orchestration: Orchestration, schedules: Panel<Schedule>): FlowStage[] {
  const steps = orchestration.steps.length
  const known = !schedules.pending && !schedules.failed

  return [
    !known
      ? { label: 'the cli or a schedule', hint: 'not read', icon: Terminal }
      : schedules.items.length > 0
        ? {
            label: schedules.items[0].name,
            hint: schedules.items.length > 1 ? `+${schedules.items.length - 1} more` : 'schedule',
            icon: CalendarClock,
          }
        : { label: 'konfig orchestrations run', hint: 'cli', icon: Terminal },
    { label: orchestration.name, icon: Workflow, subject: true },
    { label: `${steps} step${steps === 1 ? '' : 's'}`, hint: 'in order', icon: ListOrdered },
    { label: 'run', hint: 'recorded', icon: History },
  ]
}

// What the chain says, in one line, as the diagram's accessible name. Without it
// the strip's only text path is a nameless ordered list, announced as "list, 4
// items" - true, and useless on the one panel where the picture carries the
// mechanism.
function flowLabel(orchestration: Orchestration, schedules: Panel<Schedule>): string {
  const steps = orchestration.steps.length
  const started =
    schedules.pending || schedules.failed
      ? 'started by the cli or a schedule'
      : schedules.items.length === 0
        ? 'started from the cli'
        : `started by ${schedules.items.length === 1 ? schedules.items[0].name : `${schedules.items.length} schedules`}`

  return `${orchestration.name}, ${started}, runs ${steps} step${steps === 1 ? '' : 's'} in order and records a run`
}

// The row shape the aside's two link lists share: a card holding a real list of
// links, one per line.
//
// role="list" for the reason Flow.tsx spells out: Tailwind's preflight sets
// `list-style: none` on every list, and Safari drops list semantics from one
// styled that way - so the element carrying "there are three of these" stopped
// being a list on the one browser that does it.
//
// A ul rather than the DetailCard these two used to sit in. DetailCard renders a
// `<dl>`, and an `<a>` is not valid content for one - a dl takes dt/dd (or a div
// wrapping them) and nothing else - so both lists were anchors parented by a
// definition list, which is neither a list nor a set of pairs to assistive tech.
function LinkList({ children }: { children: ReactNode }) {
  return (
    <Card className="gap-0 p-0">
      <ul role="list" className="divide-y divide-border">
        {children}
      </ul>
    </Card>
  )
}

// focus-ring-inset, not a hand-written focus-visible triple. These links fill
// their card edge to edge, so an outset ring is clipped; and the console has
// exactly two focus treatments, which is what stops the ring changing weight as
// an operator tabs down a page. The triple was typed out here twice.
const rowLink =
  'focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40'

function LinkChevron() {
  return (
    <ChevronRight
      aria-hidden
      className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
    />
  )
}

// Who fires this, other than a person at a terminal. The schedule pages carry
// the same relation from their side; without it here, an orchestration that runs
// itself every night looks manual.
//
// Three readings, not one. "no schedule fires this" is a claim about the
// organisation's schedules, so it may only be made once they have been read: a
// failed schedules fetch used to render it, which told an operator their nightly
// migration was manual.
function TriggeredBy({
  schedules,
  orchestration,
}: {
  schedules: Panel<Schedule>
  orchestration: Orchestration
}) {
  if (schedules.pending) return <PanelLoading label="schedules" />
  if (schedules.failed)
    return (
      <PanelError
        icon={CalendarClock}
        title="schedules unavailable"
        hint="schedules could not be loaded; the request to the controlplane failed."
        onRetry={schedules.retry}
        retrying={schedules.retrying}
      />
    )

  if (schedules.items.length === 0)
    return (
      <DetailEmpty>
        no schedule fires this: it runs when the cli asks, with{' '}
        <code className="whitespace-nowrap text-ui">
          konfig orchestrations run {orchestration.name}
        </code>
        .
      </DetailEmpty>
    )

  return (
    <LinkList>
      {schedules.items.map((schedule) => {
        const described = describeCron(schedule.cron)
        return (
          <li key={schedule.id}>
            <Link
              to="/schedules/$scheduleId"
              params={{ scheduleId: schedule.id }}
              className={rowLink}
            >
              <CalendarClock aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              {/* Stacked, and neither half truncated. Both were `min-w-0
                  truncate` on one line, and two truncating siblings in a 400px
                  aside starve each other: the desktop render read
                  "nightly-maintenance-wi… every day…" and the 560px one
                  "nightl… e…" - a schedule name cut to six characters, with no
                  tooltip and no second copy of it anywhere on the page. On its
                  own line the name has the whole row to wrap into (break-words:
                  it is a structured identifier), and the cadence, which is the
                  secondary fact, sits under it as its own line. */}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="break-words">{schedule.name}</span>
                {/* The cron expression is the schedule's own data where
                    describeCron cannot read it, so it keeps its casing and
                    breaks rather than widening the aside. */}
                <span className={cn(subtextClass, 'break-words')}>
                  {described ?? schedule.cron}
                </span>
              </span>
              <LinkChevron />
            </Link>
          </li>
        )
      })}
    </LinkList>
  )
}

// The run history, and the reason a failed fetch here gets an error panel
// rather than the DetailEmpty line it used to share with a genuine absence.
//
// "this orchestration has not run yet" is a real state and usually the reason an
// operator opened the page - it means nobody has ever triggered this, which is
// worth acting on. Rendering it for a runs query that failed sends them to their
// schedules and their cli history to explain a silence that is really the
// controlplane not answering. The orchestration itself comes from a different
// query, so this panel failing on its own is the normal case rather than an edge.
function RecentRuns({ runs }: { runs: Panel<OrchestrationRun> }) {
  if (runs.pending) return <PanelLoading label="run history" />
  if (runs.failed)
    return (
      <PanelError
        icon={History}
        title="run history unavailable"
        hint="run history could not be loaded; the request to the controlplane failed."
        onRetry={runs.retry}
        retrying={runs.retrying}
      />
    )

  if (runs.items.length === 0) return <DetailEmpty>this orchestration has not run yet.</DetailEmpty>

  return (
    <LinkList>
      {runs.items.slice(0, RECENT_RUNS).map((run) => (
        <li key={run.id}>
          <Link to="/orchestration-runs/$runId" params={{ runId: run.id }} className={rowLink}>
            <RunStatusBadge status={run.status} />
            {/* whitespace-nowrap: "7h ago" is a phrase this console writes, not
                data, and §4 gives those nowrap. In the 560px render the aside
                narrowed enough to break it as "7h / ago" beside every badge. */}
            <span className={cn(subtextClass, 'ml-auto whitespace-nowrap')}>
              <DateTooltip date={run.created_at} />
            </span>
            <LinkChevron />
          </Link>
        </li>
      ))}
    </LinkList>
  )
}

// memo, with every prop memoised by the page, so a poll that changed nothing
// this page shows (another orchestration's run, a heartbeat) stops at the
// DetailStates closure instead of re-rendering the flow strip, the aside and
// the whole step rail.
const OrchestrationDetail = memo(function OrchestrationDetail({
  orchestration,
  runs,
  schedules,
  fleet,
}: {
  orchestration: Orchestration
  runs: Panel<OrchestrationRun>
  schedules: Panel<Schedule>
  fleet: Panel<Facts>
}) {
  const steps = orchestration.steps

  // Every name, and for each step the names declared before it, built once per
  // orchestration in a single pass. The per-row `new Set(steps.slice(0, i))`
  // this replaces was quadratic in the step count on every render, and - worse
  // for StepRow's memo - handed each row a brand-new Set every time.
  const { declared, earlier } = useMemo(() => {
    const seen: string[] = []
    const earlier = steps.map((s) => {
      const before = new Set(seen)
      seen.push(s.name)
      return before
    })
    return { declared: new Set(seen), earlier }
  }, [steps])

  const flowStages = useMemo(() => stages(orchestration, schedules), [orchestration, schedules])
  const label = useMemo(() => flowLabel(orchestration, schedules), [orchestration, schedules])

  return (
    <div className="space-y-6">
      <FlowPanel stages={flowStages} label={label}>
        <p>
          the steps below run one at a time, in this order. each fans its function out to the agents
          its selector matches and the next waits for it to return; a step is skipped when something
          it requires did not succeed, and the first failure stops the run unless that step is
          marked continue-on-failure.
        </p>
      </FlowPanel>

      <DetailColumns
        aside={
          <>
            <DetailSection label="triggered by">
              <TriggeredBy schedules={schedules} orchestration={orchestration} />
            </DetailSection>

            <DetailSection
              label="recent runs"
              action={
                runs.items.length > 0 && (
                  // subtextClass for the repeated half only: prose-link is the
                  // always-underlined treatment for a link inside running
                  // prose, and this is a section action, which underlines on
                  // hover like the rest of them.
                  <Link
                    to="/orchestration-runs"
                    // focus-ring, which this was the one link on the page
                    // without: tabbing onto it showed nothing at all, so a
                    // keyboard user could not tell the focus had left the
                    // section heading.
                    className={cn(
                      subtextClass,
                      'focus-ring rounded-sm underline-offset-4 hover:text-foreground hover:underline',
                    )}
                  >
                    all runs
                  </Link>
                )
              }
            >
              <RecentRuns runs={runs} />
            </DetailSection>

            <p className={subtextClass}>
              created <DateTooltip date={orchestration.created_at} /> &middot; updated{' '}
              <DateTooltip date={orchestration.updated_at} />
            </p>
          </>
        }
      >
        <DetailSection label="steps">
          {/* The declared order is what the controlplane executes, so the steps
              are an ordered list and are drawn as one, on a numbered rail.
              role="list" and the explicit aria-label for the reason Flow.tsx
              gives: preflight strips the markers, Safari then drops the list
              semantics, and the sequence is the one thing on this page that
              cannot be left to reading direction. */}
          {steps.length === 0 ? (
            <DetailEmpty>this orchestration declares no steps.</DetailEmpty>
          ) : (
            <ol role="list" aria-label="steps, in the order they run">
              {steps.map((step, i) => (
                <StepRow
                  key={step.name}
                  step={step}
                  index={i}
                  total={steps.length}
                  declared={declared}
                  earlier={earlier[i]}
                  fleet={fleet}
                />
              ))}
            </ol>
          )}
        </DetailSection>
      </DetailColumns>
    </div>
  )
})

export function View() {
  const { orchestrationId } = useParams({ strict: false })
  // isPending, never v5's isLoading: `isLoading` is `isPending && isFetching`,
  // so a first load that is paused - an offline browser, a retry inside its
  // backoff - reports false with no data, and the page falls straight through to
  // "orchestration not found". An operator would go looking in konfig.hcl for a
  // workflow that is still declared there.
  const { data: orchestrations, isPending, isError } = useQuery(orchestrationsQuery())

  // The neighbouring queries are narrowed with `select` to the slice this page
  // shows, keyed on the route's id. The runs history and the fleet both poll,
  // and they are organisation-wide: unselected, every tick for *any*
  // orchestration's run, or any agent's heartbeat, re-rendered this page.
  // Selected, React Query structurally shares the narrowed result and only
  // notifies when it really changed. useCallback because a select function
  // that changes identity is re-run on every render.
  //
  // Filtered on the route param rather than on the loaded orchestration's id,
  // because that is the id the orchestration is looked up by below - the two
  // are equal whenever there is an orchestration to render.
  const selectRuns = useCallback(
    (runs: OrchestrationRun[]) =>
      runs.filter((r) => r.orchestration_id === orchestrationId).slice(0, RECENT_RUNS),
    [orchestrationId],
  )
  const selectSchedules = useCallback(
    (schedules: Schedule[]) =>
      schedules.filter(
        (s) => s.kind === 'orchestration' && s.target.orchestration_id === orchestrationId,
      ),
    [orchestrationId],
  )
  const allRuns = useQuery({ ...orchestrationRunsQuery(), select: selectRuns })
  const allSchedules = useQuery({ ...schedulesQuery(), select: selectSchedules })
  const agents = useQuery({ ...agentsQuery(), select: selectFleetFacts })

  const orchestration = useMemo(
    () => orchestrations?.find((o) => o.id === orchestrationId),
    [orchestrations, orchestrationId],
  )

  // The panels are built here, at the top level, rather than inside the
  // DetailStates closure where they used to be: a hook cannot run there, and a
  // panel object rebuilt on every render defeats the memo on everything that
  // takes one.
  //
  // `retrying` is isFetching only while the panel is failed, and false
  // otherwise. The runs history polls every 5-10s, so isFetching on its own
  // flips twice per tick and would rebuild the panel - and re-render the whole
  // memoised detail under it - for a fetch that changes nothing on screen.
  // `refetch` is bound once per observer, so it is a stable dependency.
  const fleet = useMemo<Panel<Facts>>(
    () => ({ items: agents.data ?? NONE, pending: agents.isPending, failed: agents.isError }),
    [agents.data, agents.isPending, agents.isError],
  )
  const { refetch: refetchRuns } = allRuns
  const runsRetrying = allRuns.isError && allRuns.isFetching
  const runs = useMemo<Panel<OrchestrationRun>>(
    () => ({
      items: allRuns.data ?? NONE,
      pending: allRuns.isPending,
      failed: allRuns.isError,
      retry: () => void refetchRuns(),
      retrying: runsRetrying,
    }),
    [allRuns.data, allRuns.isPending, allRuns.isError, refetchRuns, runsRetrying],
  )
  const { refetch: refetchSchedules } = allSchedules
  const schedulesRetrying = allSchedules.isError && allSchedules.isFetching
  const schedules = useMemo<Panel<Schedule>>(
    () => ({
      items: allSchedules.data ?? NONE,
      pending: allSchedules.isPending,
      failed: allSchedules.isError,
      retry: () => void refetchSchedules(),
      retrying: schedulesRetrying,
    }),
    [
      allSchedules.data,
      allSchedules.isPending,
      allSchedules.isError,
      refetchSchedules,
      schedulesRetrying,
    ],
  )

  return (
    // DetailStates resolves isPending -> isError -> absent -> content in the one
    // order that reads correctly, and cannot be got wrong at a call site. The
    // branches were typed out here by hand; the default not-found hint is the
    // git-source one, which is right for an orchestration - konfig.hcl is the
    // only place one can come from, so a missing orchestration really is a
    // missing declaration.
    <DetailStates
      isPending={isPending}
      isError={isError}
      entity={orchestration}
      subject="orchestration"
      backTo="/automation/orchestrations"
      backLabel="orchestrations"
    >
      {(orchestration) => {
        const steps = orchestration.steps.length
        const gated = orchestration.steps.filter((s) => s.require && s.require.length > 0).length
        const batched = orchestration.steps.filter((s) => s.batch).length

        return (
          <DetailPage
            backTo="/automation/orchestrations"
            backLabel="orchestrations"
            subject="orchestration"
            title={orchestration.name}
            actions={
              <Button size="sm" variant="outline" asChild>
                <Link to="/orchestration-runs">
                  <History aria-hidden />
                  runs
                </Link>
              </Button>
            }
            meta={[
              `${steps} step${steps === 1 ? '' : 's'}`,
              gated > 0 && `${gated} gated on an earlier step`,
              batched > 0 && `${batched} rolled out in waves`,
              <>
                updated <DateTooltip date={orchestration.updated_at} />
              </>,
            ]}
          >
            <OrchestrationDetail
              orchestration={orchestration}
              runs={runs}
              schedules={schedules}
              fleet={fleet}
            />
          </DetailPage>
        )
      }}
    </DetailStates>
  )
}
