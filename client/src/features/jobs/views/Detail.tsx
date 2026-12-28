import { memo, useMemo } from 'react'
import { Link, useParams } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { CopyIcon } from 'lucide-react'
import type { Job, JobAgentResult } from '@/lib/api/types'
import { jobQuery } from '@/features/jobs/queries'
import { countText, hasFailed, jobRollup, resultRank } from '@/features/jobs/rollup'
import { StateReport } from '@/features/agents/components/StateReport'
import { convergeOutcome, parseConvergeSummary } from '@/features/agents/converge'
import { cn, copyToClipboard } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import { PayloadView } from '@/components/PayloadView'
import { subtextClass } from '@/components/typography'
import {
  DetailCard,
  DetailColumns,
  DetailEmpty,
  DetailPage,
  DetailRow,
  DetailSection,
  DetailStates,
} from '@/components/Detail'
import { outcomeVariant } from '@/components/status-variant'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'

// One fan-out, agent by agent.
//
// The controlplane has served this since phase 1 and the console imported none
// of it, so a reactor that converged forty hosts was discoverable only as forty
// loose events, and an orchestration step rendered `job <uuid>` as dead text.
// Polled rather than streamed: the list already refreshes on a timer, an SSE
// connection per open detail page is a connection the server holds, and a job
// that finishes in 130 ms across a thousand agents does not need sub-second
// updates to read correctly.

// The output pane's ceiling, as one number for both renderers below: a report
// and a command's stdout are the same reading surface on this page, and two
// literals are how they end up two heights. `max-h-80` rather than
// `max-h-[20rem]` - the arbitrary value this file used to carry is the same
// twenty rems, and the scale step is the one that survives a theme change.
const PANE_HEIGHT = 'max-h-80'

// What an agent that sent nothing is actually telling us, which is four
// different things.
//
// A per-agent result carrying neither output nor error read as a blank card at
// every status, and "has not answered yet" is not "answered with nothing" - the
// first is the common state on a page that polls a run in flight, and the
// second is a fact about the run. Neither is a failure that lost its message.
function missingOutput(status: string): string {
  switch (status) {
    case 'pending':
      return 'dispatched. this agent has not picked the task up yet, so there is nothing to report.'
    case 'running':
      return 'this agent is running the task. its output appears here when it finishes.'
    case 'failed':
      return 'this agent failed and sent no output with the failure.'
    case 'completed':
      return 'this agent finished without sending any output.'
    default:
      // A newer agent can report a status this console has never heard of, and
      // guessing which of the three above it means is how a running task reads
      // as a finished one.
      return 'this agent sent no output, and a status this console cannot read.'
  }
}

// One agent's return: who answered, what it said, and whether it worked.
//
// A plain Card rather than DetailCard: DetailCard wraps its children in a
// `<dl>`, which only admits `div`/`dt`/`dd`, and this card holds a `<pre>` and
// a `<p>`. An agent's report is not a key/value list, and the page's summary
// card below is - so they use different primitives rather than one of them
// emitting invalid markup for the look.
//
// memo because the page polls every three seconds while a job is in flight and
// can hold a thousand of these. Each one parses its output (convergeOutcome,
// parseConvergeSummary) and may render a whole StateReport, and before this a
// poll that changed one agent's status re-parsed and re-rendered all of them.
// React Query's structural sharing hands back the same object for an agent
// whose result did not change, so the shallow comparison skips exactly those -
// and in a running job most agents have either finished or not started, so
// that is nearly every card on every poll.
const AgentResult = memo(function AgentResult({ agent }: { agent: JobAgentResult }) {
  const { body, headline } = convergeOutcome(agent.result ?? '', agent.error ?? '')
  const failed = hasFailed(agent)
  // Whether this return is a converge report or a command's output, asked of
  // the text rather than assumed from the job's function name: `konfig run`
  // dispatches both, and a `state` job that died before it could report has no
  // per-resource lines either. StateReport over a command's stdout renders
  // every line as a grey note row, which loses the shape of the output an
  // operator came to read.
  const isReport = parseConvergeSummary(body) !== undefined

  return (
    // content-visibility because this list is unbounded: a fleet-wide job is a
    // thousand cards, each with an output pane, and laying out and painting all
    // of them on arrival (and again on every poll that touches the list) was a
    // long task before the first one could be read. Off-screen cards are
    // skipped until scrolled near; the intrinsic size is a header and a short
    // pane, and `auto` remembers each card's real height once rendered so the
    // scrollbar settles. The same treatment as the agents fleet's cards. Card's
    // own overflow-hidden means the paint containment this implies clips
    // nothing that was not already clipped.
    <Card className="gap-0 p-0 [contain-intrinsic-size:auto_8rem] [content-visibility:auto]">
      {/* flex-wrap, so the two things on this line never compete: the status
          word below is the controlplane's own and has no length limit, and with
          a single nowrap row it won the argument every time - in a 560px
          container a `deferred_to_maintenance_window` status shrank the agent
          id beside it to `f4c82…`, which is not an identifier, on the one page
          whose job is to say which host broke. Wrapped, a status too long for
          the row drops to a line of its own and the id keeps the full width. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
        {/* focus-ring rather than a hand-written focus-visible ring: this is a
            link in a list of up to a thousand, and tabbing down them must not
            change ring weight halfway.
            `break-words` rather than `truncate`: this is an agent uuid, and
            §4's recourse test fails for it - a truncated uuid is not a value
            anybody can paste, and the card offers no other copy of it. Its
            hyphens are break opportunities, so it wraps between groups. */}
        <Link
          to="/agents/$agentId"
          params={{ agentId: agent.agent_id }}
          className="focus-ring min-w-0 break-words rounded-sm text-sm font-medium underline decoration-border underline-offset-4 hover:decoration-foreground"
        >
          {agent.agent_id}
        </Link>
        {/* The console's one status-to-colour map. This file used to hold a
            fifth copy of it that answered `secondary` for `completed`, so an
            agent that did exactly what it was told wore the grey pill that
            means "no outcome to report", and `default` - the solid primary
            pill - for any status it could not place.
            `outcomeVariant` rather than its typed sibling `knownOutcomeVariant`
            even though this field is typed `TaskStatus`: the typed one indexes
            the record, so a status a newer agent sends that is outside the
            generated union comes back `undefined` and the badge falls straight
            back to that same solid `default`. The free-form path goes through
            the Map and answers `outline` - a bordered pill with no tint - which
            is the reading this pass exists to give an unknown word.
            The `failed` flag is the verdict outranking the word: `konfig run`
            counts an error string as a failure whatever the status says, and
            the console must not call a run clean that the CLI exited non-zero
            on.
            data-verbatim because index.css lowercases every badge as chrome,
            and this word is the controlplane's rather than ours.
            shape="block" because this chip carries data rather than one of our
            own short words (§3): the status is whatever word a newer agent
            sends, and forced through the `pill` geometry a long one is a
            max-content nowrap box that cannot give ground. `block` caps it at
            max-w-full and lets it wrap inside itself, so a status longer than
            the card is still readable rather than pushing everything else out
            of the way. */}
        <Badge
          data-verbatim
          shape="block"
          variant={outcomeVariant(agent.status, failed)}
          className="ml-auto shrink-0"
        >
          {agent.status}
        </Badge>
      </div>

      <div className="border-t border-border px-4 py-3">
        {body ? (
          isReport ? (
            // A converge's return is a per-resource report, so it is rendered
            // as one - diffs tinted, verdicts read - rather than dropped into
            // the page as grey prose.
            <StateReport
              text={body}
              headline={headline}
              tone={failed ? 'failed' : 'muted'}
              className={PANE_HEIGHT}
            />
          ) : (
            // A command's output is unbounded in both directions: a stack
            // trace, a rendered template line, a base64 blob. `pre` alone pins
            // every line to one row and leaves the pane scrolling sideways to
            // read an error, so the whitespace is kept and the wrapping
            // allowed; `break-words` rather than `break-all` because break-all
            // also splits ordinary prose mid-word, and a package manager's
            // sentence came out unreadable. The overflow stays for the one
            // thing wrapping cannot fix, a line of aligned columns - and it is
            // on this box, so the page body never scrolls.
            <pre
              data-verbatim
              className={cn(
                PANE_HEIGHT,
                'overflow-auto whitespace-pre-wrap break-words rounded-lg border p-4 font-mono text-ui leading-relaxed',
                failed
                  ? 'border-destructive/30 bg-destructive/10 text-destructive'
                  : 'border-border bg-muted/40',
              )}
            >
              {body}
            </pre>
          )
        ) : (
          // Our sentence about the agent, not the agent's own words, so it is a
          // <p> in the body face rather than a mono box pretending to hold
          // output that does not exist.
          <p className={subtextClass}>{missingOutput(agent.status)}</p>
        )}
      </div>
    </Card>
  )
})

// The job itself, once there is one. Split out so the entity arrives non-null
// from DetailStates rather than being read through `?.` on every line.
function JobDetail({ job }: { job: Job }) {
  // Memoised on the job because both walk every agent's result - jobRollup
  // filters the array twice, the sort below is n log n over a thousand rows -
  // and a route component re-renders with whatever is above it, not only when
  // its data changed. With structural sharing `job` is the same object until an
  // answer actually differs, so these run once per change rather than per render.
  const rollup = useMemo(() => jobRollup(job), [job])

  // Worst first, so the two failures in a hundred returns are at the top of the
  // page instead of ninety-eight rows down it. Array.prototype.sort is stable,
  // so within a rank the controlplane's own order survives and a poll does not
  // shuffle the cards under the cursor; a card only moves when its status
  // changes, which is the one time an operator wants it to.
  //
  // The rejected alternative was to keep the arrival order and add a list of
  // links to the failures at the top. That is a second copy of the same rows,
  // and it goes stale on exactly the poll this page exists to watch.
  //
  // `?? []` covers both shapes the field takes: the detail endpoint sends an
  // array, the list endpoint sends a literal `null` (controlplane jobReport
  // declares Agents with no omitempty), and this page is reachable with a cache
  // entry from either.
  const ordered = useMemo(
    () => [...(job.agents ?? [])].sort((a, b) => resultRank(a) - resultRank(b)),
    [job.agents],
  )

  // Targeted agents with no task row at all. A batched job dispatches its later
  // waves after the earlier ones return, so these are not missing data - they
  // are agents whose turn has not come, and they are invisible in the list
  // above because there is nothing yet to show for them.
  const undispatched = Math.max(0, (rollup.total ?? 0) - ordered.length)

  const args = job.args ?? {}
  const hasArgs = Object.keys(args).length > 0

  return (
    <DetailPage
      backTo="/jobs"
      backLabel="jobs"
      subject="job"
      title={job.function}
      badges={
        <Badge variant={rollup.variant} className="tabular-nums">
          {rollup.label}
        </Badge>
      }
      meta={[
        // What caused it. An operator's own run says so rather than leaving a
        // gap that reads as missing data.
        job.trigger ? job.trigger : 'triggered by an operator',
        `${countText(rollup.total)} agent${rollup.total === 1 ? '' : 's'}`,
        <>
          started <DateTooltip date={job.created_at} />
        </>,
      ]}
    >
      {/* One live region for the surface, the shape TestReport.tsx uses. The
          page polls until the job completes, so a screen reader left on "in
          flight: 40 of 100 agents have answered" has no other way to learn that
          it finished. One node, not one per card: a hundred live regions
          interrupt each other. */}
      <p role="status" className="sr-only">
        {rollup.detail}
      </p>

      <DetailColumns
        aside={
          <DetailSection label="summary">
            <DetailCard>
              {/* DetailRow rather than a hand-rolled dt/dd pair: this card used
                  to nest its own <dl> inside DetailCard's, which is invalid and
                  left the label/value pairing unreadable to assistive tech.
                  countText because 0 and "we were not told" are different
                  claims - see rollup.ts. */}
              <DetailRow label="returned">
                <span className="tabular-nums">
                  {countText(rollup.answered)} of {countText(rollup.total)}
                </span>
              </DetailRow>
              <DetailRow label="failed">
                <span className="tabular-nums">{countText(rollup.failed)}</span>
              </DetailRow>
              <DetailRow label="still to answer">
                <span className="tabular-nums">{countText(rollup.awaiting)}</span>
              </DetailRow>
              {/* A job id is data and is what an operator pastes into a CLI or a
                  ticket, so it is kept verbatim and allowed to break rather than
                  widening the card.
                  Stacked, and not a DetailRow like the three counts above it,
                  because a 36-character opaque token and its label cannot share
                  one line in a ~170px aside. DetailRow is a flex row whose `dt`
                  and `dd` both carry `min-w-0`, so neither has a min-content
                  floor and flexbox shrinks them in proportion to their
                  max-content: the uuid is six times the label's width, so the
                  label is what disappears. The render read `jo`/`b`/`id` down
                  the left of the card at a 560px container and `job`/`id` even
                  at desktop, next to a uuid wrapped mid-group. Capping the
                  value instead does not fix it - proportional shrink still
                  takes the label below its own min-content - and `break-all`
                  (which this row used to carry) makes it worse by dropping the
                  value's min-content to one character.
                  `break-words` on the value: a uuid's hyphens are real break
                  opportunities, so it wraps between groups. A `div` between the
                  `dl` and its `dt`/`dd` is what DetailRow itself emits, so the
                  card's `divide-y` still draws this row's rule.
                  The copy button is the reason a ticket gets the whole id: a
                  uuid wrapped over two lines is easy to half-select, and
                  copyToClipboard toasts either way, so a refused clipboard
                  write is said rather than leaving the last thing copied to be
                  pasted. */}
              <div className="px-4 py-2.5 text-sm">
                <dt className="text-muted-foreground">job id</dt>
                <dd className="mt-1 flex items-start gap-2">
                  <code className="min-w-0 break-words text-ui">{job.id}</code>
                  <button
                    type="button"
                    onClick={() => void copyToClipboard(job.id, 'job id copied')}
                    aria-label="copy job id"
                    className="focus-ring ml-auto shrink-0 rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <CopyIcon aria-hidden className="size-3.5" />
                  </button>
                </dd>
              </div>
            </DetailCard>
          </DetailSection>
        }
      >
        {hasArgs && (
          <DetailSection label="arguments">
            {/* The command string, the selector, the batch size: what was
                actually dispatched, which the page did not show at all. Read as
                what it is rather than as a JSON dump, with the raw bytes one
                click away, because a job is evidence. */}
            <PayloadView payload={args} />
          </DetailSection>
        )}

        <DetailSection label="agents">
          {ordered.length === 0 ? (
            // Two different nothings. A job whose selector matched no agent was
            // never going to have results, and telling somebody they "appear
            // here as they land" leaves them watching a page that will not
            // change.
            <DetailEmpty>
              {rollup.reading === 'untargeted'
                ? 'no agent was targeted by this job, so there is nothing to show.'
                : 'no agent has returned yet; results appear here as they land.'}
            </DetailEmpty>
          ) : (
            <div className="space-y-3">
              {/* Said out loud, because the order is load-bearing on a page that
                  can be a thousand cards long and is only worth explaining when
                  it differs from the order the results arrived in. */}
              {(rollup.failed ?? 0) > 0 && (
                <p className={subtextClass}>failures first, then agents still to answer.</p>
              )}
              {ordered.map((agent) => (
                <AgentResult key={agent.task_id} agent={agent} />
              ))}
              {undispatched > 0 && (
                <p className={subtextClass}>
                  {undispatched === 1
                    ? '1 more targeted agent has no task yet'
                    : `${undispatched} more targeted agents have no task yet`}
                  ; a batched job dispatches its next wave as the current one returns.
                </p>
              )}
            </div>
          )}
        </DetailSection>
      </DetailColumns>
    </DetailPage>
  )
}

// View is one job's per-agent results.
//
// A converge that failed sends its report and the one-line count separately, so
// reading the error first would replace this host's whole report with the line
// counting it - on the one page whose job is to say which of a hundred hosts
// broke, and on what.
export function View() {
  const { jobId } = useParams({ strict: false })
  const { data: job, isPending, isError } = useQuery(jobQuery(jobId ?? ''))

  // DetailStates rather than this page's own branch. It used to read
  // `if (isError || !job) return <DetailNotFound>`, which told an operator the
  // job "may have been removed from the git source" whenever the controlplane
  // did not answer - a cause that is wrong twice over, because a job is history
  // and no git source declares one in the first place.
  return (
    <DetailStates
      isPending={isPending}
      isError={isError}
      entity={job}
      subject="job"
      backTo="/jobs"
      backLabel="jobs"
      notFoundHint="a job is fleet history rather than a declared object: this id may belong to another organisation, or RETENTION_DAYS may have pruned the run."
    >
      {(found) => <JobDetail job={found} />}
    </DetailStates>
  )
}
