import { memo } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Copy } from 'lucide-react'
import { orchestrationRunQuery, orchestrationsQuery } from '@/features/orchestrations/queries'
import type { OrchestrationRun, StepResult } from '@/lib/api/types'
import { isApiError } from '@/lib/api'
import { cn, copyToClipboard } from '@/lib/utils'
import {
  knownOutcomeVariant,
  outcomeVariant,
  type StatusVariant,
} from '@/components/status-variant'
import { subtextClass } from '@/components/typography'
import { DateTooltip } from '@/components/DateTooltip'
import { RunStatusBadge } from '@/components/StatusBadge'
import {
  DetailCard,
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

// The console's word for a step the engine never executed, which is the reading
// this page exists to get right and the one it used to get wrong.
//
// The controlplane fails a run fast: the moment a step fails without
// `continue_on_failure`, every step still `pending` is written as `skipped` and
// the run is completed as `failed` (internal/controlplane/orchestration.go). A
// run that dies on its own requisite cycle never orders a step at all, so its
// steps stay `pending` forever under a `failed` run. Both of those are "did not
// run, and never will" - and rendering them as the words the wire used said
// "skipped" (which everywhere else in this console means "nothing to do") or
// "pending" (which means "your turn is coming"). An operator reading a column
// of pending steps under a dead run waits for a deploy that stopped ten minutes
// ago. Whether a step ran is the fact; the status word alone cannot carry it,
// because the same word means different things either side of the run's own
// status.
const DID_NOT_RUN = 'did not run'

// Why it did not run. Three reasons, all of them derivable from the run alone,
// and none of them invented: the engine only ever skips a step because a
// requisite did not succeed, and only ever abandons pending steps because a
// step failed.
const STOPPED = 'the run stopped at a failed step.'
const REQUISITE = 'a requisite step did not succeed.'
const NEVER_ORDERED = 'the run ended before this step was reached.'
const NO_OUTCOME = 'the run ended without recording an outcome for this step.'

interface StepReading {
  // The word on the pill. Either the controlplane's own, or this page's reading
  // of a step that never ran.
  word: string
  variant: StatusVariant
  // The sentence under the step. Present only when the step did not run, which
  // is the one case where the word needs a reason beside it.
  note?: string
  // Whether `word` came off the wire. index.css lowercases every badge, so a
  // status word this console has not heard of has to keep its own casing -
  // lowercasing it is the console restating what it was told.
  verbatim?: boolean
}

// The two facts about the run as a whole that every step is read against.
//
// Derived once per run rather than inside `reading`, which used to take the run
// and re-scan all of its steps for a failure on every step it read - quadratic
// in the step count, twice per render (once for the rows, once for the header's
// tally), on a page that polls every 3s while the run is live. Passing two
// booleans instead of the run is also what lets StepRow skip a re-render: the
// run object is new on every poll, these two almost never change.
interface RunContext {
  // The run has finished, one way or another.
  stopped: boolean
  // Some step in it failed.
  wrecked: boolean
}

function runContext(run: OrchestrationRun): RunContext {
  return {
    stopped: run.status !== 'running',
    wrecked: run.steps.some((s) => s.status === 'failed'),
  }
}

// What one step's status means given what the run as a whole did.
//
// The run's status is the context the step's status is read in, which is why
// this takes both: `pending` under a running run and `pending` under a failed
// one are opposite facts. Nothing here is a second copy of the
// status-to-variant map - the colours still come from status-variant.ts, and
// the branches below are about which *word* is true.
function reading(step: StepResult, { stopped, wrecked }: RunContext): StepReading {
  // `skipped` is never "nothing to do" in a run: the engine writes it when a
  // requisite has not succeeded, or when it is abandoning the tail of a failed
  // run. The shared map answers `secondary` for the word, and that is kept
  // deliberately - `warning` (what the local copy this file used to carry said)
  // paints four abandoned steps amber next to the one red step that actually
  // broke, so the page reports five problems and buries the one worth reading.
  // The word and the reason carry the distinction instead, per §2: colour is
  // never the only thing saying it.
  if (step.status === 'skipped')
    return {
      word: DID_NOT_RUN,
      variant: knownOutcomeVariant('skipped'),
      note: wrecked ? STOPPED : REQUISITE,
    }

  if (step.status === 'pending')
    return stopped
      ? {
          word: DID_NOT_RUN,
          variant: knownOutcomeVariant('skipped'),
          note: wrecked ? STOPPED : NEVER_ORDERED,
        }
      : { word: 'pending', variant: knownOutcomeVariant('pending') }

  // A step left `running` under a run that has finished is not in flight, it is
  // a record with a hole in it - a controlplane that went away mid-step. Worth
  // a warning, because unlike every other reading here nobody can tell from
  // this page whether the work happened.
  if (step.status === 'running' && stopped)
    return { word: 'no result', variant: 'warning', note: NO_OUTCOME }

  // Everything that genuinely ran keeps the controlplane's own word for it.
  //
  // Through `outcomeVariant` rather than `knownOutcomeVariant`: the typed
  // lookup is total over the union the generated types describe, so it answers
  // `undefined` for a status a newer controlplane invents, and an undefined
  // variant is badge.tsx's solid `default` pill - a deliberate-looking,
  // uncoloured-by-outcome shape that says nothing. The free-form path falls back
  // to `outline`, which is the honest "here is the word, I have no reading for
  // it". `failed` is passed as false because StepResult carries no error field
  // of its own; the status *is* the verdict here.
  return { word: step.status, variant: outcomeVariant(step.status, false), verbatim: true }
}

// The fan-out bar takes its colour from the reading above rather than from a
// second map keyed on the raw status, which is what this file used to hold: the
// pill and the bar could then disagree about one step, and the bar's own lookup
// had no answer at all for a status off the wire it did not know (an unfilled
// bar, which reads as "no progress"). Keyed by variant, so it is one row per
// reading and the compiler checks it is total.
//
// Solid fills of the outcome tokens, as StatusDot already does: they are tuned
// as foreground colours, which is a stricter bar than a 4px rule needs, and the
// bar is aria-hidden decoration over a count that is stated in words.
const BAR: Record<StatusVariant, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-destructive',
  info: 'bg-info',
  secondary: 'bg-muted-foreground/30',
  outline: 'bg-muted-foreground/30',
}

// The run's progression as one strip: a segment per step, in declared order,
// filled with the same reading the step's own pill and bar take below. A run
// of a dozen steps is taller than a laptop screen, and "how far did it get, and
// where did it break" is the question this page is opened with - the strip
// answers it before the first row, without re-sorting anything.
//
// aria-hidden decoration over facts stated in words twice already (the meta
// strip's tally and every step's own pill), so colour is never the only thing
// carrying it. Taking the readings rather than the steps is what keeps it from
// disagreeing with the rows: it is the same `reading` call, not a second map.
//
// flex-wrap with a 4px floor per segment: at a 360px phone a forty-step run
// would otherwise push the strip past the card's edge, where overflow-hidden
// cuts the tail - the end of the run, which is where a failure usually sits.
function RunStrip({ readings }: { readings: StepReading[] }) {
  return (
    <div aria-hidden className="flex flex-wrap gap-1 border-b border-border px-4 py-3">
      {readings.map((read, i) => (
        <span key={i} className={cn('h-1.5 min-w-1 flex-1 rounded-full', BAR[read.variant])} />
      ))}
    </div>
  )
}

// What the steps section says about itself while the run is live, and the
// page's one announcement of the run moving.
//
// The page polls every 3s until the run settles, and before this nothing said
// so: a sighted operator could not tell a page that refreshes from a snapshot,
// and a screen-reader user heard nothing at all when a deploy they were waiting
// on failed. The sr-only status node is rendered for every state, not only
// while running, because a live region announces changes to a node that is
// already there - mounted only for `running` it would vanish at the very
// transition it exists to report. Its text moves only when the run's status or
// its succeeded count does, so a poll that brings nothing new says nothing.
function LiveNote({
  status,
  succeeded,
  total,
}: {
  status: OrchestrationRun['status']
  succeeded: number
  total: number
}) {
  return (
    <span className="flex items-center gap-1.5">
      {status === 'running' && (
        <span className={cn(subtextClass, 'inline-flex items-center gap-1.5')}>
          {/* motion-safe: the pulse is the one moving thing on the page, and
              the word beside it says the same without it. */}
          <span aria-hidden className="size-1.5 rounded-full bg-info motion-safe:animate-pulse" />
          updating live
        </span>
      )}
      <span role="status" className="sr-only">
        {`run ${status}${total > 0 ? `, ${succeeded} of ${total} steps succeeded` : ''}`}
      </span>
    </span>
  )
}

// memo, and the reason StepRow takes the run's two booleans rather than the run:
// React Query structurally shares each poll's answer, so a step whose counts did
// not move keeps its object identity, and only the step that is actually
// fanning out re-renders on each 3s tick instead of the whole list.
const StepRow = memo(function StepRow({
  step,
  index,
  count,
  stopped,
  wrecked,
}: {
  step: StepResult
  index: number
  count: number
  stopped: boolean
  wrecked: boolean
}) {
  const read = reading(step, { stopped, wrecked })
  // Whether the step ever fanned out to anything. A step that did not run has
  // no targets, so its counts are 0 of 0 - and "0/0 returned" is the same
  // sentence a step whose every agent answered would write.
  const fanned = step.total > 0
  const done = fanned ? Math.min(step.returned / step.total, 1) : 0

  return (
    <li className="px-4 py-3">
      {/* flex-wrap, so the status can drop to a line of its own rather than
          taking the name's width. Nothing wraps at the widths this page is
          normally read at; it is what the row does when a verbatim status word
          off the wire is wider than the space left. Without it - and with the
          name floored below - the 27-character `awaiting_maintenance_window`
          pill held its min-content and the name beside it was squeezed to about
          40px, which rendered a 66-character step name as twenty stacked
          two-letter fragments. */}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {/* The ordinal is decoration: the position is said in words below, so a
            screen reader reading "1" then the name would hear it twice. */}
        <span aria-hidden className="w-5 shrink-0 text-ui tabular-nums text-muted-foreground">
          {index + 1}
        </span>
        {/* break-words, not `truncate`, and the difference is the whole reading:
            a step name is operator-authored and the only place this page names
            it, so clipping it leaves nothing to recover it from - there is no
            tooltip and no copy button here. Rendered at a 560px container it
            was worse than a clipped tail: the widest status pill below is
            `shrink-0`, so the name got what was left and step 6 of the seeded
            run rendered as the single character `a…`. A step name breaks at
            every `-`, so break-words keeps the whole identifier and only ever
            wraps it (§4: a structured identifier, not an opaque token).

            `min-w-32` is the width floor §4 asks for beside it, and it is what
            makes the wrap above happen: a `flex-1` name whose basis is zero
            never forces a line break, so the floor is the thing that says the
            name comes first and the pill goes below. */}
        <span className="min-w-32 flex-1 break-words font-medium">
          {/* The whole point of an orchestration is that the database migration
              precedes the web-tier restart, so the position is part of the
              step's name to anybody who cannot see the rail of numbers. The
              `<ol>` alone is not enough - Tailwind's preflight removes the list
              style, and a list styled that way loses its semantics in Safari. */}
          <span className="sr-only">
            step {index + 1} of {count}:{' '}
          </span>
          {step.name}
        </span>
        {fanned ? (
          <span className={cn(subtextClass, 'shrink-0 tabular-nums')}>
            {step.returned}/{step.total}
            <span className="sr-only"> agents returned</span>
          </span>
        ) : (
          <span className={cn(subtextClass, 'shrink-0')}>
            &mdash;
            <span className="sr-only">no agents targeted</span>
          </span>
        )}
        {/* Two geometries, because the pill holds two different kinds of thing.
            Every word this page writes ('did not run', 'no result', 'pending')
            is a short label that must never wrap, which is the `pill` default.
            A verbatim word is the controlplane's own vocabulary and unbounded -
            the seeded `awaiting_maintenance_window` is 27 characters with no
            break opportunity in it - so it takes `shape="block"` (§3), which
            caps it at the row width and wraps it instead of forcing the row
            wide. Dropping `shrink-0` with it is the other half: a nowrap pill
            that cannot shrink starves the step name beside it. */}
        <Badge
          variant={read.variant}
          shape={read.verbatim ? 'block' : 'pill'}
          data-verbatim={read.verbatim}
          className={read.verbatim ? undefined : 'shrink-0'}
        >
          {read.word}
        </Badge>
      </div>
      {/* Drawn only for a step that has targets. A zero-width bar under a step
          that never ran is indistinguishable from one that has just started,
          which is the confusion the whole page is trying to remove. The count
          beside the status already carries this for a screen reader. */}
      {fanned && (
        <div aria-hidden className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
          <div
            className={cn('h-full transition-all', BAR[read.variant])}
            style={{ width: `${Math.round(done * 100)}%` }}
          />
        </div>
      )}
      {read.note && <p className={cn(subtextClass, 'mt-1.5')}>{read.note}</p>}
      {/* The job id was dead text: the one thing an operator wants from a
          failed step is which agents it failed on, and that is a page now. */}
      {step.job_id && (
        <p className={cn(subtextClass, 'mt-1.5')}>
          <Link
            to="/jobs/$jobId"
            params={{ jobId: step.job_id }}
            className="focus-ring rounded-sm underline decoration-border underline-offset-4 hover:decoration-foreground"
          >
            {/* break-words rather than break-all: a job id is an opaque uuid,
                but it is dashed, so break-words wraps it at those dashes and
                keeps the groups readable, where break-all splits it at
                whatever character lands on the margin. The width cap the rule
                asks for is the `p` itself (§4). */}
            job <code className="break-words text-2xs">{step.job_id}</code>
          </Link>
        </p>
      )}
    </li>
  )
})

// A failed fetch is not a missing run: an operator chasing a failed deploy must
// not be told the run is gone when the controlplane is simply down.
export function View() {
  const { runId } = useParams({ strict: false })

  const { data: run, isPending, isError, error } = useQuery(orchestrationRunQuery(runId ?? ''))
  const {
    data: orchestrations,
    isPending: definitionsPending,
    isError: definitionsFailed,
  } = useQuery(orchestrationsQuery())

  // The controlplane answers a run it does not hold with a 404, and a run id
  // that is not a uuid with a 400 (internal/controlplane/orchestration.go), so
  // both of those arrive here as a rejected query - and the error card then
  // blamed an unreachable controlplane for a stale bookmark. A request that was
  // answered is not an outage: these two are the controlplane telling us there
  // is no such run, which is the not-found reading.
  //
  // Only these two. A 401 or a 403 is a session or a permission, and reporting
  // either as "this run does not exist" hides the thing the operator can act
  // on.
  const answeredMissing = isApiError(error) && (error.status === 404 || error.status === 400)

  return (
    <DetailStates
      isPending={isPending}
      isError={isError && !answeredMissing}
      entity={answeredMissing ? null : run}
      subject="run"
      backTo="/orchestration-runs"
      backLabel="orchestration runs"
      error="could not load this run"
      // DetailNotFound's default hint is the git source, and it is right for
      // every config object in the console - a profile or a module is gone
      // because the repo stopped declaring it. A run is not one of those: it is
      // execution history the controlplane wrote, and no repo has ever
      // mentioned this id. Sending an operator to read their konfig.hcl for a
      // run that is not there is the jobs page's bug, one page over.
      //
      // The phrase itself is kept out of the sentence rather than negated: "not
      // something the git source declares" still puts the repo in front of
      // somebody reading under pressure, and the hint's whole job is to point
      // at the one place that can answer.
      notFoundHint="a run is recorded when an orchestration fires; check the id, or find the run in the history."
    >
      {/* The body is a closure over the loaded run rather than a component of
          its own: DetailStates hands back the entity non-null, and a nested
          component declared here would be a new type on every render - React
          would unmount and remount the whole page on each poll, which is the
          one thing a live surface must not do. Everything below reads `run`
          from this argument, so a poll that lands while the page is open
          renders the run as it is now, not as it was when something captured
          it. */}
      {(run) => {
        const definition = orchestrations?.find((o) => o.id === run.orchestration_id)
        const total = run.steps.length
        const succeeded = run.steps.filter((s) => s.status === 'succeeded').length
        const failed = run.steps.filter((s) => s.status === 'failed')
        // Counted through `reading` rather than by a second predicate over the
        // statuses, so the header's tally and the pills below it cannot
        // disagree about which steps never happened.
        const context = runContext(run)
        // One reading per step, shared by the strip and the tally so neither
        // can disagree with the other, or with the pills StepRow draws.
        const readings = run.steps.map((s) => reading(s, context))
        const unrun = readings.filter((r) => r.word === DID_NOT_RUN).length

        return (
          <DetailPage
            backTo="/orchestration-runs"
            backLabel="orchestration runs"
            title={run.name}
            subject="run"
            badges={<RunStatusBadge status={run.status} />}
            // The run id appears nowhere on the page but the address bar, and
            // it is what an operator pastes into an incident note, an api call
            // or a message to whoever owns the orchestration. copyToClipboard
            // toasts the outcome, failure included.
            actions={
              <Button
                size="sm"
                variant="outline"
                onClick={() => void copyToClipboard(run.id, 'run id copied')}
              >
                <Copy aria-hidden />
                copy id
              </Button>
            }
            // "<settled>/<total> steps complete" counted the failed step and every
            // abandoned one as complete, so a run that died two steps into five
            // said "2/5 steps complete" - the phrase a healthy run in progress
            // uses. The three facts are separated now, and each is omitted when it
            // is zero rather than printed as a zero: "0 failed" on a clean run is
            // noise, and a run with no steps recorded has no ratio to state.
            meta={[
              total > 0 && `${succeeded}/${total} steps succeeded`,
              failed.length > 0 && `${failed.length} failed`,
              unrun > 0 && `${unrun} never ran`,
              <>
                started <DateTooltip date={run.created_at} />
              </>,
              <>
                updated <DateTooltip date={run.updated_at} />
              </>,
            ]}
          >
            <DetailColumns
              aside={
                <>
                  {/* Ahead of the definition panel when it is here at all: "why did
                  it stop" is the question that brought the operator to the
                  page, and it was below a card naming the workflow they already
                  know they are looking at. */}
                  {failed.length > 0 && (
                    <DetailSection label="where it stopped">
                      <DetailCard>
                        {/* DetailRow's own markup, with one class changed, and
                            the change is the point: its `dd` is `min-w-0`, so
                            it shrinks below its own content, and beside a label
                            holding a 71-character step name flex gave the value
                            about eight pixels. The reading was already down to
                            four characters for that reason -
                            "{returned}/{total} returned" had broken as "4/ 12
                            ret ur ne d" in a 186px aside - and four characters
                            were not enough either: the render showed "4/1",
                            with the last digit past the Card's
                            `overflow-hidden`. A ratio missing its last digit is
                            worse than no ratio, because it reads as a whole
                            number.
                            `shrink-0` on the value is the fix, and it cannot
                            come from the call site: the shrinking item is the
                            `dd` the primitive emits, not this span. Reported
                            against components/Detail.tsx (a `valueClassName`,
                            or `shrink-0` on the `dd` with `min-w-0` kept on the
                            `dt`) rather than fixed there - that file is out of
                            scope. The name still wraps: it is the unbounded
                            side, and it is what should take the room. */}
                        {failed.map((step) => (
                          <div
                            key={step.name}
                            className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-sm"
                          >
                            <dt className="min-w-0 break-words text-muted-foreground">
                              {step.name}
                            </dt>
                            <dd className="shrink-0 tabular-nums">
                              {step.returned}/{step.total}
                              {/* The word for whoever cannot see the column it
                                  sits in, which is what the step rows above do
                                  with the same ratio. */}
                              <span className="sr-only"> agents returned</span>
                            </dd>
                          </div>
                        ))}
                      </DetailCard>
                      {unrun > 0 && (
                        <p className={subtextClass}>
                          {unrun} later step{unrun === 1 ? '' : 's'} never ran.
                        </p>
                      )}
                    </DetailSection>
                  )}

                  <DetailSection label="orchestration">
                    {/* §1's order, and it matters on this panel specifically: this
                    is a second query, so "the workflow is gone from the repo"
                    and "the request for the workflow failed" are routinely
                    different answers from the run itself, which loaded fine. */}
                    {definitionsPending ? (
                      // aria-busy on the element whose content is being
                      // swapped, and a word for the placeholder: ui/skeleton is
                      // aria-hidden, so without this the panel announced as its
                      // label and then nothing - the same reading as an
                      // orchestration that is not there. Not a role="status":
                      // the page's announcement has already fired for the run,
                      // and a second live region for an aside panel is the
                      // noise §2 exists to stop (InventoryRow makes the same
                      // call for the same reason).
                      <div aria-busy>
                        <Skeleton className="h-11" />
                        <span className="sr-only">loading the orchestration</span>
                      </div>
                    ) : definitionsFailed ? (
                      <DetailEmpty>the orchestration this ran could not be loaded.</DetailEmpty>
                    ) : definition ? (
                      // A Card rather than DetailCard: DetailCard's children sit in
                      // a `dl`, which may hold only dt/dd, and this panel is one
                      // link rather than a key/value pair.
                      <Card className="gap-0 p-0">
                        <Link
                          to="/orchestrations/$orchestrationId"
                          params={{ orchestrationId: definition.id }}
                          className="focus-ring-inset group flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
                        >
                          {/* The same three calls as a step row above, for the
                              same reason: `truncate` took this name down to
                              `deploy…` in the aside column while the step count
                              and the chevron beside it kept every pixel they
                              wanted, and break-words on its own then broke it
                              mid-word ("deploy-observa / bility-node-exporter")
                              because nothing said the name comes first. Floored
                              and allowed to wrap, the count drops below it
                              instead. */}
                          <span className="min-w-32 break-words font-medium">
                            {definition.name}
                          </span>
                          <span className={cn(subtextClass, 'ml-auto shrink-0')}>
                            {definition.steps.length} step
                            {definition.steps.length === 1 ? '' : 's'}
                          </span>
                          <ChevronRight
                            aria-hidden
                            className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                          />
                        </Link>
                      </Card>
                    ) : (
                      <DetailEmpty>
                        the orchestration this ran has been removed from the git source.
                      </DetailEmpty>
                    )}
                  </DetailSection>
                </>
              }
            >
              <DetailSection
                label="steps"
                action={<LiveNote status={run.status} succeeded={succeeded} total={total} />}
              >
                {total === 0 ? (
                  // Not a ratio of zero, and not a skeleton: a run whose steps
                  // could not be ordered (a requisite cycle) is recorded with no
                  // step results at all, and it is the run most likely to be read
                  // as "nothing has started yet".
                  <DetailEmpty>this run recorded no steps.</DetailEmpty>
                ) : (
                  <Card className="gap-0 p-0">
                    <RunStrip readings={readings} />
                    {/* Steps in the order the controlplane stored them, which is
                        the order they were declared in - and deliberately not
                        re-sorted here by status or by time. The order is the
                        object: a reader who sees the web-tier restart above the
                        database migration has read the run backwards. It also
                        means nothing moves under the cursor when a poll lands
                        mid-run. role="list" because Tailwind's preflight drops
                        the list style, and Safari drops list semantics with
                        it. */}
                    <ol role="list" className="divide-y divide-border">
                      {run.steps.map((step, i) => (
                        <StepRow
                          key={step.name}
                          step={step}
                          index={i}
                          count={total}
                          stopped={context.stopped}
                          wrecked={context.wrecked}
                        />
                      ))}
                    </ol>
                  </Card>
                )}
              </DetailSection>
            </DetailColumns>
          </DetailPage>
        )
      }}
    </DetailStates>
  )
}
