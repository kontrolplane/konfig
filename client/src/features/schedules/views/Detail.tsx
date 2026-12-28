import { useMemo, type ReactNode } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  CalendarClock,
  ChevronRight,
  Clock,
  HelpCircle,
  Server,
  Workflow,
} from 'lucide-react'
import type { Agent, Orchestration, Schedule, ScheduleKind } from '@/lib/api/types'
import { schedulesQuery } from '@/features/schedules/queries'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching } from '@/lib/selector'
import { cronNeverFires, cronPhrase, ZONE_NOTE } from '@/features/schedules/cron'
import { scheduleKind, UNKNOWN_KIND_NOTE } from '@/features/schedules/schedule'
import { DateTooltip } from '@/components/DateTooltip'
import { SelectorCard } from '@/components/SelectorCard'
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
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { PanelError } from '@/components/PanelStates'

// Whether the orchestration a schedule points at is known, still being asked
// for, or was asked for and came back without it. Three readings of the same
// blank space, and the page used to render all three as the bare id: an
// operator could not tell "we have not loaded the names yet" from "this id is
// dangling and you have to go and fix konfig.hcl" from "the controlplane did not
// answer". Only the middle one is an instruction, and it is the one that was
// invisible.
//
// `retry` refetches the orchestrations alone, for the failed reading: the
// schedule itself loaded, and only the name beside its id is missing.
type OrchestrationRead = {
  orchestration?: Orchestration
  isPending: boolean
  isError: boolean
  retry?: () => void
  retrying?: boolean
}

// A caution that the schedule will not do what it says. Shared by the "never
// fires" expression and the empty matched set, because they are the same fact to
// an operator - the automation they are relying on is not happening - and were
// two different treatments on one page.
//
// --warning rather than --destructive: the schedule is valid and the
// controlplane is healthy. Before the warning token existed this had to borrow
// destructive, which overstated it into a failure.
function Caution({ children }: { children: ReactNode }) {
  return (
    <p className={cn(subtextClass, 'mt-2 flex items-baseline gap-1.5 text-warning')}>
      <AlertTriangle aria-hidden className="size-3 shrink-0 translate-y-0.5" />
      {children}
    </p>
  )
}

// One label/value row, laid out on a shared key column rather than with
// DetailRow's flex.
//
// Why not DetailRow: its `dt` and `dd` are both flex items carrying `min-w-0`,
// so neither has an automatic minimum size and the two shrink in proportion to
// their max-content. The values on this page are the widest kind the console
// holds - a 58-character function name, a bare uuid, the controlplane's own
// unbounded kind string - so the label lost that division: in the desktop render
// the target card's "function" came out as "functio / n", and in the 560px one
// as "fun / cti / on", three stacked fragments of a word the console wrote
// itself. The card's own `fires` label broke into "fire / s" the same way.
//
// `grid-cols-kv` (index.css) is minmax(0, auto) for the label and
// minmax(0, 1fr) for the value: the label column is exactly the width of the
// longest label and the value wraps into whatever is left, so a label can no
// longer be squeezed by a value beside it. The modules, profiles and values
// detail pages lay their key/value cards out this way already, for the same
// reason. Handed to DetailCard's `listClassName`, which owns the `dl`, so these
// rows are not wrapped in a second one.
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

// The chain this schedule sits in, with its own values in it: the clock, the
// schedule, and what firing sets off. The same three stages the automation hub
// draws generically, so a concrete schedule reads as an instance of the concept.
function stages(
  schedule: Schedule,
  kind: ScheduleKind | null,
  read: OrchestrationRead,
): FlowStage[] {
  const phrase = cronPhrase(schedule.cron)
  const { target } = schedule
  const { orchestration } = read

  // A kind the console cannot read gets its own stage rather than the run one.
  // Drawing "run <nothing>" for it is the diagram asserting a fan-out that the
  // controlplane's switch - two cases, no default - does not perform.
  const effect: FlowStage =
    kind === null
      ? { label: 'nothing this console can read', hint: schedule.kind, icon: HelpCircle }
      : kind === 'orchestration'
        ? {
            label: orchestration?.name ?? target.orchestration_id ?? 'orchestration',
            hint: orchestration
              ? `${orchestration.steps.length} step${orchestration.steps.length === 1 ? '' : 's'}`
              : undefined,
            icon: Workflow,
            // The chain is often the first place an operator meets the object
            // next to the one they came for, so where the name is known the
            // stage is the way there.
            to: orchestration ? '/orchestrations/$orchestrationId' : undefined,
            params: orchestration ? { orchestrationId: orchestration.id } : undefined,
          }
        : {
            label: `run ${target.function || 'no function set'}`,
            hint: target.selector?.requirements?.length ? 'on matching agents' : 'on every agent',
            icon: Server,
          }

  return [
    {
      label: phrase?.text ?? schedule.cron,
      // The expression under the sentence, and whose clock beside it. A stage
      // reading "at 02:00" is the one place on this page an operator forms a
      // plan, and the controlplane's zone is not the browser's.
      hint: phrase
        ? phrase.anchored
          ? `${schedule.cron} · ${ZONE_NOTE}`
          : schedule.cron
        : ZONE_NOTE,
      icon: Clock,
    },
    { label: schedule.name, icon: CalendarClock, subject: true },
    effect,
  ]
}

// What fires, in words, for the paragraph under the chain. Split out because it
// is three sentences now rather than two, and the orchestration one has to say
// which of its three readings it is on.
function effectSentence(
  schedule: Schedule,
  kind: ScheduleKind | null,
  read: OrchestrationRead,
  matched: number,
  fleetKnown: boolean,
): ReactNode {
  if (kind === null) return <>does nothing this console can describe</>

  if (kind === 'orchestration') {
    const { orchestration, isPending, isError } = read
    if (orchestration)
      return (
        <>
          starts the{' '}
          <Link
            to="/orchestrations/$orchestrationId"
            params={{ orchestrationId: orchestration.id }}
            className="prose-link"
          >
            {orchestration.name}
          </Link>{' '}
          orchestration, which records a run
        </>
      )

    const id = (
      <code className="break-words text-ui">{schedule.target.orchestration_id || '—'}</code>
    )
    // The same blank, three different sentences. "no longer declared" is an
    // instruction to go and edit konfig.hcl, and it is a lie while the
    // orchestrations are still in flight or after their request failed.
    if (isPending) return <>starts orchestration {id}, whose name is still loading</>
    if (isError) return <>starts orchestration {id}, whose name could not be loaded</>
    return <>starts orchestration {id}, which the git source no longer declares</>
  }

  return (
    <>
      runs the <code className="text-ui">{schedule.target.function || '—'}</code> function on the
      agents it matches
      {fleetKnown && (
        <>
          {' '}
          (<span className="tabular-nums">{matched}</span> right now)
        </>
      )}
    </>
  )
}

// A run schedule fans out to the agents its selector matches; one matching
// nothing fires on an empty fleet every time it comes round.
//
// What firing does, in words. A schedule acts with nobody watching, so the page
// says it plainly before listing the fields it was declared with.
function ScheduleDetail({
  schedule,
  read,
  agents,
  known,
  fleetFailed,
}: {
  schedule: Schedule
  read: OrchestrationRead
  agents: Agent[]
  known: boolean
  fleetFailed: boolean
}) {
  const kind = scheduleKind(schedule)
  const { target } = schedule
  // `target.selector` arrives for every run schedule whether one was declared or
  // not: pkg/types.ScheduleTarget holds Selector by value, and Go's `omitempty`
  // does nothing to a struct - so the "matches every agent" case reaches the
  // console as `{requirements: null}`, not as an absent field. SelectorCard and
  // agentsMatching both read that as no requirements, which is what
  // pkg/targeting.Matches does with it too (`every` over an empty list is true).
  const selector = kind === 'run' ? target.selector : undefined
  // Memoised because this is a selector evaluated against every agent in the
  // fleet, and the page re-renders for reasons that change neither input: the
  // orchestrations query settling, the schedules list refetching on focus. The
  // fleet query polls every 10s but is structurally shared, so `agents` keeps
  // its reference until an agent actually changes and the match is not redone
  // on a poll that brought nothing new.
  const matched = useMemo(
    () => (selector ? agentsMatching(selector, agents) : agents),
    [selector, agents],
  )
  const args = target.args ?? {}
  const hasArgs = Object.keys(args).length > 0
  const phrase = cronPhrase(schedule.cron)
  const never = cronNeverFires(schedule.cron)

  return (
    <div className="space-y-6">
      {/* `label` names the diagram for a screen reader. Without it the strip -
          which is the one place on this page a picture carries the information -
          announces as "list, 3 items", which is true and useless. */}
      <FlowPanel
        stages={stages(schedule, kind, read)}
        label={`what fires ${schedule.name}, and what it sets off`}
      >
        <p>
          {phrase ? (
            <>
              fires <span className="text-foreground">{phrase.text}</span>
            </>
          ) : (
            <>
              fires on <code className="text-ui">{schedule.cron}</code>
            </>
          )}
          , matched to the minute in the controlplane&apos;s own local time, and{' '}
          {effectSentence(schedule, kind, read, matched.length, known)}.
          {/* Spelled out only for the expressions it applies to. pkg/cron reads
              the wall clock off time.Now() in the controlplane's zone, so a
              wall-clock schedule inherits that zone's discontinuities: on the
              spring-forward day the named hour does not exist and the sweep
              never sees it, and on the fall-back day it arrives twice an hour
              apart - further apart than schedule.go's 45s dedupe window, so
              both are dispatched. An operator scheduling a maintenance window
              has to know that; one scheduling "every 15 minutes" does not, and
              telling them anyway is how the note stops being read. */}
          {phrase?.anchored && (
            <>
              {' '}
              the clock is the controlplane host&apos;s, not this browser&apos;s, so a daylight
              saving change there will skip this schedule on the day the hour does not exist and run
              it twice on the day it repeats.
            </>
          )}
        </p>
      </FlowPanel>

      <DetailGrid>
        <DetailSection label="target">
          {kind === null ? (
            // Neither of the two target shapes is safe to draw for a kind the
            // controlplane's own switch does not handle, so the page shows what
            // it was sent and says it cannot read it.
            <>
              <FieldCard>
                <Field label="kind">
                  {/* break-words, not break-all: a kind is a structured
                      identifier and break-all splits it at an arbitrary
                      character even when the column has room for the whole
                      word. Only reached when the column genuinely cannot hold
                      it. */}
                  <code data-verbatim className="break-words text-ui font-normal">
                    {schedule.kind || '—'}
                  </code>
                </Field>
              </FieldCard>
              <Caution>{UNKNOWN_KIND_NOTE}</Caution>
            </>
          ) : kind === 'orchestration' ? (
            <OrchestrationTarget schedule={schedule} read={read} />
          ) : (
            <FieldCard>
              <Field label="function">
                {/* break-words rather than break-all: a fully-qualified
                    function name has no space or hyphen in it, so it breaks
                    only where it has to - and where it has to, it breaks once
                    at the column edge instead of at an arbitrary character
                    part way along a segment. */}
                <code data-verbatim className="break-words text-ui font-normal">
                  {target.function || '—'}
                </code>
              </Field>
              {target.batch && (
                <Field label="batch">
                  <code data-verbatim className="text-ui font-normal">
                    {target.batch}
                  </code>
                </Field>
              )}
            </FieldCard>
          )}
        </DetailSection>

        <DetailSection label="schedule">
          <FieldCard>
            {/* The expression and its reading, one above the other: an operator
                comparing this page against konfig.hcl needs the characters, and
                one asking "does this run tonight?" needs the sentence.

                break-words, not break-all: a cron's fields are separated by
                spaces, so normal wrapping already breaks it between fields
                rather than through one. `0 0,6,12,18 1,15` split as
                `0 0,6,12,1` / `8 1,15` is a different expression to the eye. */}
            <Field label="cron">
              <code data-verbatim className="break-words text-ui font-normal">
                {schedule.cron}
              </code>
            </Field>
            {phrase && (
              <Field label="fires">
                <span className="font-normal">
                  {phrase.text}
                  {phrase.anchored && <span className={subtextClass}> {ZONE_NOTE}</span>}
                </span>
              </Field>
            )}
            <Field label="kind">
              {kind === null ? (
                // data-verbatim because [data-slot='badge'] is one of index.css's
                // lowercasing selectors and this is the controlplane's own
                // string: a kind sent as `Canary` reaching the operator as
                // `canary` is the console misquoting the one value on the page it
                // cannot interpret. The two known kinds are words the console
                // chose and are lowercase in the source already.
                // shape="block" as well, because this is the one badge on the
                // page whose text the console does not choose: as a nowrap,
                // overflow-hidden pill a longer kind is cut off mid-word, and a
                // kind an operator cannot read in full tells them nothing about
                // the schedule that is not running.
                //
                // wrap-anywhere because block on its own was not enough: the
                // badge's text is an anonymous flex item, its automatic minimum
                // size is its min-content, and `break-words` leaves that at the
                // whole word for a camel-cased kind with no break opportunity -
                // so `max-w-full` never bound and a 39-character kind overran
                // the card's right edge in the render, where Card's
                // overflow-hidden cut it off.
                <Badge data-verbatim shape="block" variant="warning" className="wrap-anywhere">
                  {schedule.kind || 'no kind'}
                </Badge>
              ) : (
                <Badge variant="secondary">{kind}</Badge>
              )}
            </Field>
            <Field label="next run">
              {schedule.next_run_at ? (
                <span className="font-normal">
                  <DateTooltip date={schedule.next_run_at} future />
                </span>
              ) : (
                <span className="font-normal text-muted-foreground">never</span>
              )}
            </Field>
            <Field label="last run">
              {schedule.last_run_at ? (
                <span className="font-normal">
                  <DateTooltip date={schedule.last_run_at} />
                </span>
              ) : (
                // "never" and not a dash: the schedule arrived, and it carrying
                // no last_run_at is a fact about the schedule rather than a gap
                // in what the console was told.
                <span className="font-normal text-muted-foreground">never</span>
              )}
            </Field>
          </FieldCard>
          {/* An expression the controlplane accepts and no calendar can satisfy.
              `0 0 30 2 *` syncs cleanly, sweeps forever, and is reported nowhere
              else - so the one page about this schedule is where it has to be
              said. */}
          {never && <Caution>this expression never fires: {never}.</Caution>}
        </DetailSection>

        {kind === 'run' && (
          <DetailSection
            label="agents"
            action={
              known && (
                <span className={cn(subtextClass, 'tabular-nums')}>
                  {matched.length} of {agents.length}
                </span>
              )
            }
          >
            {selector ? (
              <SelectorCard selector={selector} subject="this schedule" />
            ) : (
              <DetailEmpty>
                no selector: this schedule runs on every agent in the organisation.
              </DetailEmpty>
            )}
            {/* Two different causes behind the same zero, and only one of them is
                about this schedule. A fleet with nothing enrolled makes every
                selector match nothing, and telling an operator to go and fix a
                selector that is fine is the §1 mistake in miniature. */}
            {known && matched.length === 0 && (
              <Caution>
                {agents.length === 0
                  ? 'no agents are enrolled, so each firing runs on nothing'
                  : 'no agent matches, so each firing runs on nothing'}
              </Caution>
            )}
            {/* Without the fleet the match count is unknowable, and a silent gap
                reads as "matches everything", the riskiest thing to assume of a
                schedule that fires on its own. */}
            {!known && (
              <p className={cn(subtextClass, 'mt-2')}>
                {fleetFailed
                  ? 'could not load the fleet, so the agents this schedule fires on are unknown.'
                  : 'loading the fleet to work out which agents this schedule fires on…'}
              </p>
            )}
          </DetailSection>
        )}

        {/* The args tile is always drawn for a run schedule, because "this
            function runs with its defaults" is a fact about the declaration and
            a missing tile is not: a section that disappears is indistinguishable
            from one that has not loaded, and on a grid of equal tiles it also
            reflows the two beside it. An orchestration schedule gets the tile
            only when args are present, and then to say they are dead weight -
            fireSchedule passes Target.Args to prepareJob on the run branch only,
            so args declared on an orchestration schedule are read by nothing. */}
        {(kind === 'run' || hasArgs) && (
          <DetailSection label="args">
            {hasArgs ? (
              <DetailCode language="json">{JSON.stringify(args, null, 2)}</DetailCode>
            ) : (
              <DetailEmpty>no args: the function runs with its declared defaults.</DetailEmpty>
            )}
            {kind === 'orchestration' && hasArgs && (
              <Caution>
                the controlplane passes args only to a run schedule&apos;s function, so these are
                ignored
              </Caution>
            )}
          </DetailSection>
        )}
      </DetailGrid>

      <p className={subtextClass}>
        created <DateTooltip date={schedule.created_at} /> &middot; updated{' '}
        <DateTooltip date={schedule.updated_at} />
      </p>
    </div>
  )
}

// The orchestration this schedule starts, in whichever of the four states the
// orchestrations query is in. The card's job is to make the pending, failed and
// dangling readings look different from each other; they were one bare id.
function OrchestrationTarget({ schedule, read }: { schedule: Schedule; read: OrchestrationRead }) {
  const { orchestration, isPending, isError, retry, retrying } = read
  const id = schedule.target.orchestration_id

  if (orchestration)
    return (
      <DetailCard>
        <Link
          to="/orchestrations/$orchestrationId"
          params={{ orchestrationId: orchestration.id }}
          // focus-ring-inset, not a hand-typed `focus-visible:ring-2
          // focus-visible:ring-inset focus-visible:ring-ring`. Re-typing the
          // triple is how the console ended up with two ring weights on one
          // page: the ui/ primitives carry ring-3/ring-ring/50 and every
          // hand-built element carried ring-2/ring-ring, so tabbing from the
          // search box onto a row visibly changed the ring. Inset because this
          // link fills its card edge to edge and an outset ring is clipped.
          className="focus-ring-inset group flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
        >
          {/* break-words with a floor, not `truncate`: this is the one place
              the page names the orchestration it fires, so a clipped tail
              left nothing to recover it from - no tooltip, no second copy.
              The same three calls the run page's orchestration panel makes:
              the floor says the name comes first, and flex-wrap drops the
              step count below it rather than squeezing the name into
              fragments in a narrow tile. */}
          <span data-verbatim className="min-w-32 flex-1 break-words font-medium">
            {orchestration.name}
          </span>
          <span className={cn(subtextClass, 'ml-auto shrink-0')}>
            {orchestration.steps.length} step
            {orchestration.steps.length === 1 ? '' : 's'}
          </span>
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
          />
        </Link>
      </DetailCard>
    )

  // Not asked yet. The id is already knowable from the schedule, so it stays on
  // the row and only the name is a placeholder - swapping the whole card for a
  // skeleton would hide the one value this state does have.
  if (isPending)
    return (
      <FieldCard>
        <Field label="orchestration">
          {/* break-words: a uuid breaks at its hyphens, which is a reading an
              operator can still compare against konfig.hcl. break-all broke it
              mid-group. */}
          <code data-verbatim className="break-words text-ui font-normal">
            {id || '—'}
          </code>
        </Field>
        <Field label="name">
          <span className="inline-flex items-center gap-2">
            <span role="status" className="sr-only">
              loading orchestrations
            </span>
            <Skeleton className="h-4 w-32" />
          </span>
        </Field>
      </FieldCard>
    )

  return (
    <>
      <FieldCard>
        <Field label="orchestration">
          <code data-verbatim className="break-words text-ui font-normal">
            {id || '—'}
          </code>
        </Field>
      </FieldCard>
      {/* The distinction the bare id could not make. "no longer declared" sends
          an operator to konfig.hcl, and it is the wrong instruction when the
          truth is that the request for the orchestrations failed - the same
          error-versus-empty confusion §1 is about, one panel down. */}
      {/* A panel with a retry rather than a line of prose: the schedule
          loaded and only this name is missing, so asking again for the
          orchestrations is the one useful thing to offer here. */}
      {isError ? (
        <div className="mt-2">
          <PanelError
            icon={Workflow}
            title="orchestration unavailable"
            hint="the name of the orchestration this fires could not be loaded; the request to the controlplane failed."
            onRetry={retry}
            retrying={retrying}
          />
        </div>
      ) : !id ? (
        <Caution>no orchestration id is set, so this schedule fires nothing</Caution>
      ) : (
        <Caution>no orchestration with this id is declared in the git source</Caution>
      )}
    </>
  )
}

// A stable stand-in while the fleet loads, so the match memo in ScheduleDetail
// is not handed a fresh empty array (and so recomputed) on every render.
const NO_AGENTS: Agent[] = []

// A failed schedule list must not be reported as a deleted schedule: the
// operator would go looking in the git repo for something still declared there,
// instead of retrying a controlplane that is down.
export function View() {
  const { scheduleId } = useParams({ strict: false })
  // isPending, never isLoading - see DetailStates. Its branch order
  // (pending -> error -> absent -> content) is the whole correctness story here:
  // this page used to hand-roll the same four branches, with a bare
  // DetailSkeleton that drew the two-column body while the real body below is a
  // DetailGrid, so the page visibly redrew from a wide column plus an aside into
  // equal tiles on the frame the schedule landed. `layout="grid"` is what makes
  // the placeholder the shape of what replaces it.
  const { data: schedules, isPending, isError } = useQuery(schedulesQuery())
  const orchestrations = useQuery(orchestrationsQuery())
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())

  return (
    <DetailStates
      isPending={isPending}
      isError={isError}
      entity={schedules?.find((s) => s.id === scheduleId)}
      subject="schedule"
      backTo="/automation/schedules"
      backLabel="schedules"
      layout="grid"
      // No notFoundHint: DetailNotFound's default is the git-source reason, and a
      // schedule is exactly the kind of object that reason is true of - it is
      // gone because a schedule block left konfig.hcl. Only the agent page has
      // to override it.
    >
      {(schedule) => {
        const read: OrchestrationRead = {
          orchestration: orchestrations.data?.find(
            (o) => o.id === schedule.target.orchestration_id,
          ),
          isPending: orchestrations.isPending,
          isError: orchestrations.isError,
          retry: () => void orchestrations.refetch(),
          retrying: orchestrations.isError && orchestrations.isFetching,
        }
        const phrase = cronPhrase(schedule.cron)

        return (
          <DetailPage
            backTo="/automation/schedules"
            backLabel="schedules"
            subject="schedule"
            title={schedule.name}
            badges={
              scheduleKind(schedule) === null ? (
                <Badge data-verbatim shape="block" variant="warning" className="wrap-anywhere">
                  {schedule.kind || 'no kind'}
                </Badge>
              ) : (
                <Badge variant="secondary">{schedule.kind}</Badge>
              )
            }
            meta={[
              phrase ? (
                <>
                  {phrase.text}
                  {phrase.anchored && <span className={subtextClass}> {ZONE_NOTE}</span>}
                </>
              ) : (
                <code data-verbatim className="break-words text-ui">
                  {schedule.cron}
                </code>
              ),
              // The next run before the last: it is the question an operator
              // planning around a schedule opens the page with. Dropped when
              // the expression can never fire, which the Caution below says.
              schedule.next_run_at && (
                <>
                  next run <DateTooltip date={schedule.next_run_at} future />
                </>
              ),
              schedule.last_run_at ? (
                <>
                  last run <DateTooltip date={schedule.last_run_at} />
                </>
              ) : (
                'never run'
              ),
              <>
                updated <DateTooltip date={schedule.updated_at} />
              </>,
            ]}
          >
            <ScheduleDetail
              schedule={schedule}
              read={read}
              agents={agents ?? NO_AGENTS}
              known={fleetKnown}
              fleetFailed={fleetFailed}
            />
          </DetailPage>
        )
      }}
    </DetailStates>
  )
}
