import { AlertTriangle, ChevronRight, FileText, RefreshCw, type LucideIcon } from 'lucide-react'
import { type ReactNode, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/List'
import { labelClass, subtextClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import type { ResourceOutcome, ResourceSource } from '@/lib/api/types'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'
import { buildStateSections, unknownStateKinds, type StateRow } from '@/features/agents/state'
import {
  OutcomeBadge,
  SourcePill,
  StateOrphans,
  StateSummary,
  StateUnrecognised,
} from '@/features/agents/components/StatePanel'
import { useAgentState } from '../agent'

// A resource row (src/features/agents/state.ts reads those off the document)
// with what this page adds to it: the layer it was inherited from, and the
// outcome of the last converge. The payload view renders the same rows without
// either, which is the whole difference between the two.
type Row = StateRow & {
  source?: ResourceSource
  outcome?: ResourceOutcome
}

// One resource-kind list on the page, ready to render.
interface Section {
  icon: LucideIcon
  label: string
  rows: Row[]
}

// A row's code body. Its own component so the tokeniser runs once per body
// rather than on every render: the state query polls while the tab is open, and
// a file resource's body is a whole rendered config file.
// Collapsed by default, because a body is a whole rendered config file and a
// host with a dozen managed files rendered a page metres long: the list of what
// this agent holds - which is what the tab is for - could not be scanned without
// scrolling through the contents of every file in it. The line count is on the
// summary so the size of what is behind it is known before opening.
//
// A native `details` rather than a Collapsible: it is a real disclosure for
// assistive tech and the keyboard without any state, and browser find-in-page
// can still reach a closed body in the browsers that support it.
function RowBody({
  body,
  language,
  name,
}: {
  body: string
  language?: CodeLanguage
  name: string
}) {
  const html = useMemo(() => (language ? highlightCode(body) : ''), [body, language])
  const lines = useMemo(() => body.split('\n').length, [body])

  return (
    // min-w-0 because this is a grid item spanning every track of the row's
    // subgrid: without it the item floors at the content width of the `pre`
    // inside, and a single 400-column rendered template line widened the card
    // past the page rather than scrolling inside the box built for it.
    <details className="group col-span-full min-w-0 border-t border-border bg-muted/30">
      <summary className="focus-ring flex cursor-pointer list-none items-center gap-1.5 px-4 py-2 text-ui text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="size-3.5 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        {lines} {lines === 1 ? 'line' : 'lines'}
        {/* A host with a dozen managed files gives the keyboard a dozen of these
            disclosures, and "12 lines" is the same announcement on all of them.
            The resource is named in the accessible name so tabbing the list says
            which body is about to open; verbatim because a resource name is the
            operator's, and sr-only text sits inside no lowercasing selector but
            is still data. */}
        <span data-verbatim className="sr-only">
          {' '}
          of {name}
        </span>
      </summary>
      {/* Scrolls inside its own box (§6): a rendered config file has no line
          width we control, and the alternative was the page body scrolling
          sideways for one long line in one collapsed resource. */}
      <pre className="overflow-x-auto px-4 pb-3 font-mono text-ui">
        {language ? (
          <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          body
        )}
      </pre>
    </details>
  )
}

function RowSection({ icon: Icon, label, rows }: Section) {
  if (rows.length === 0) return null
  return (
    <section className="space-y-3">
      <h3 className={cn(labelClass, 'flex items-center gap-2')}>
        <Icon aria-hidden className="size-4" /> {label}
        {/* Full muted foreground, not the /60 this was: at the label's 2xs size
            a 60% tint of a token that only just clears 4.5:1 lands near 2.5:1 in
            the light theme, and this is a count, not decoration. */}
        <span className="tabular-nums text-muted-foreground">{rows.length}</span>
      </h3>
      {/* Grid on the card, each row a subgrid: the name column flexes while the
          source and outcome columns share tracks across every row, so provenance
          and status line up into scannable columns down the list.
          fit-content(30%)/fit-content(26%) rather than the `auto auto` these
          were, and this is the one thing on the tab a render had to find. An
          `auto` track is sized by its item's max-content contribution, clamped
          only by that item's own `max-w-56`; the name track's `minmax(0,1fr)`
          has a minimum of zero and is served last. So a row whose source *and*
          verdict are both long - the command, inherited from the 45-character
          profile and carrying a word the console cannot read - handed 14rem to
          each pill and left the name 48px in the 560 render:
          `reload-traefik-after-dynamic-configuration-change` came out as eleven
          stacked fragments (`reload`, `-`, `traefi`, `k-`, `after-`, …) and one
          row ran past the bottom of the page. That is §3.3's collapse arriving
          through grid rather than table layout, and every other section hides it
          by having a short pill in at least one of the two tracks.
          The percentage is what fixes it: fit-content(%) resolves against the
          card, so each pill track is capped at a *share* of the row instead of a
          fixed 14rem, and the name keeps ~46% at 560 - the plurality, which is
          what §4 asks for the most descriptive column. Above ~1000px the
          percentages exceed the badges' own max-w-56 and the cap wins, so the
          desktop row is pixel-identical to before (confirmed by re-render).
          26% and not the 22% tried first: at 22% the verdict track was 105px and
          the unreadable word came out as five stacked fragments of its own, the
          same failure moved one column to the right.
          Rejected: a `minmax(30%,1fr)` floor on the name track, which grid
          satisfies by shrinking the auto tracks toward *min-content* - and
          min-content under wrap-anywhere is one character, so the pills shred
          instead of the name. The fix has to cap the pills, not floor the name. */}
      <Card className="overflow-hidden p-0">
        <ul className="grid grid-cols-[minmax(0,1fr)_fit-content(30%)_fit-content(26%)]">
          {rows.map((row, i) => (
            <li
              key={row.id}
              className={cn(
                'col-span-full grid grid-cols-subgrid',
                i > 0 && 'border-t border-border',
              )}
            >
              <div className="col-span-full grid grid-cols-subgrid items-center gap-x-3 px-4 py-3">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                  {/* A resource name or rendered path can be arbitrarily long
                      (a templated path under a deep prefix), and must wrap here
                      rather than scroll the page.
                      break-words, not the break-all this was (§4). A rendered
                      path is a *structured* identifier: break-all shredded a
                      109-character one in the narrow render into
                      `/etc/traefik/dynamic/conf.d/mi | ddlewares/eu-central-1/ratelim | it-web-edge-07-...`,
                      four lines each cut mid-segment, and on the desktop render
                      it still split `...ingress-override | -defaults.yml` one
                      character short of the hyphen it could have broken at.
                      break-words takes the `/` and `-` the path already offers
                      and splits a segment only when one genuinely cannot fit.
                      min-w-0 on each span is the other half of that, and it is
                      what break-all was quietly standing in for: these are flex
                      items, their automatic minimum size is their min-content
                      width, and break-all made that one character so the item
                      always fitted. Under break-words it is the longest run
                      WebKit will not split, which at 560 was wider than the
                      column - the path ran out of its own cell and printed
                      *underneath* the source pill, proved in a 2x render of the
                      cell at its real width. With min-w-0 the item takes the
                      column's width and the text wraps inside it. */}
                  <span className="min-w-0 break-words font-mono text-sm text-foreground">
                    {row.name}
                  </span>
                  {row.detail && (
                    <span className="min-w-0 break-words font-mono text-sm text-muted-foreground">
                      {row.detail}
                    </span>
                  )}
                  {row.badges.length > 0 && (
                    <span className="min-w-0 break-words font-mono text-ui text-muted-foreground">
                      {row.badges.join('  ·  ')}
                    </span>
                  )}
                </div>
                {/* Wrapper cells keep source/status in their columns even when one
                    is absent (an empty cell still occupies its track), and push
                    the pill to the end of it, so both columns end on one edge
                    down the whole page however long a label happens to be. */}
                <div className="flex justify-end">
                  <SourcePill source={row.source} />
                </div>
                <div className="flex justify-end">
                  <OutcomeBadge outcome={row.outcome} />
                </div>
              </div>
              {row.body && <RowBody body={row.body} language={row.language} name={row.name} />}
            </li>
          ))}
        </ul>
      </Card>
    </section>
  )
}

// The whole-card message the tab shows when it has no state to lay out: none
// applied yet, or a fetch that failed.
//
// The block inside was a third design for this - a p-3 circle around a size-6
// icon, against the size-10/size-5 one every list page renders - so the same
// state was two shapes depending on which tab an operator was standing on. It
// is the shared EmptyState now, and `tone` is what keeps a failed fetch from
// reading as an agent with nothing applied.
//
// `action` is the next step, under the copy rather than inside it: EmptyState's
// hint is a paragraph, and a control set into a sentence is one a reader has to
// find mid-line.
function Notice({
  icon,
  title,
  tone,
  action,
  children,
}: {
  icon: LucideIcon
  title: string
  tone?: 'default' | 'error'
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <Card className="py-16">
      <EmptyState icon={icon} title={title} hint={children} tone={tone} />
      {action && <div className="flex justify-center">{action}</div>}
    </Card>
  )
}

// View shows the desired state one agent converges to.
//
// Three readings this tab has to keep apart, because they send an operator to
// three different places and all three leave the page with no resources on it:
//
//   - the fetch failed. Nothing is known. The operator is sent to the
//     controlplane, which is the only useful thing the page has.
//   - nothing is declared. The request succeeded and the answer is genuinely
//     empty: no profile matches this agent and it has no manual apply. The
//     operator is sent to their config repo.
//   - the agent has never converged. A full desired state, an empty outcome
//     column, and nothing wrong with either. The operator is sent to wait, or to
//     converge now. StateSummary says this one, because it is the only one of
//     the three that renders *with* the data.
//
// A failed fetch reading as "nothing applied" is the worst of the three: an
// operator checking whether a profile reached this agent would draw the exact
// opposite conclusion from the truth. A poll that fails while a state is already
// on screen keeps showing it, which is the one place this page deliberately
// differs from ListBody's exclusive branch - stale resources with a stale
// timestamp beat no page at all here, and the state query has no
// refetchInterval, so there is no poll to flicker.
//
// Orphans and unreadable kinds are both checked *before* the emptiness branch
// rather than after. A host whose entire desired state was removed renders as
// "nothing is declared", and that is exactly the host whose leftovers an
// operator needs to see; a host converging kinds this bundle cannot lay out is
// not a host with nothing declared, and saying so would be the console blaming a
// config repo for its own version.
//
// The document is read into sections of resources and then decorated with the
// provenance and converge outcome the agent reports per resource id. The reading
// itself is shared with the payload view, so a dispatched state and the state
// this page shows can never describe the same resource differently.
export function View() {
  // isPending, not v5's isLoading, and this page is the reason the distinction
  // is worth spelling out twice (Layout.tsx carries the other half). `isLoading`
  // is `isPending && isFetching`, so it is false for a first load that has no
  // data and no request in flight - a query React Query paused because the
  // browser is offline, or one waiting out a retry backoff. The page then fell
  // past both the loading and the error branch into the empty one and told the
  // operator nothing is declared for this machine, on the evidence of a request
  // that had not been sent.
  const { data: state, isPending, isError, isFetching, refetch } = useAgentState()

  const header = (
    // The house section label, which is what every other heading on this tab
    // uses. As `text-sm font-medium` it was styled *less* prominently than the
    // subsection headings nested under it, so the page's outline read upside
    // down; the description was a size below the console's body text for no
    // reason of its own.
    <div className="mb-4 space-y-1">
      <h2 className={labelClass}>desired state</h2>
      {/* max-w-3xl, the measure §4 sets for a page description: on a 2560px
          monitor this sentence was one 220-character line. */}
      <p className={cn(subtextClass, 'max-w-3xl')}>
        the merged result of every profile matching this agent plus its manual apply, rendered with
        matched values. the agent reconverges to exactly this on a schedule, so nothing changes once
        it matches.
      </p>
    </div>
  )

  if (isPending) {
    return (
      // aria-busy on the container whose content is about to be swapped, so
      // assistive tech knows the region is mid-load rather than finished and
      // wrong.
      <div aria-busy>
        {header}
        <div className="space-y-6">
          {/* The skeleton is the real layout's shape, not two equal blocks: a
              short summary strip, then a label over a taller card per section.
              A placeholder of the wrong shape is a layout shift when the data
              lands, and on a page of clickable disclosures a layout shift is a
              click that opens the wrong resource's body. Index keys are the
              sanctioned exception - these rows are static and never reorder. */}
          <Skeleton aria-hidden className="h-20 rounded-xl" />
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="space-y-3">
              <Skeleton aria-hidden className="h-3 w-24" />
              <Skeleton aria-hidden className="h-28 rounded-xl" />
            </div>
          ))}
        </div>
        {/* One announcement for the whole surface rather than one per skeleton,
            and it names what is loading: on a detail page with several polling
            surfaces, which one is busy is the only fact the announcement
            carries. The bars themselves are aria-hidden decoration. */}
        <span role="status" className="sr-only">
          loading the desired state
        </span>
      </div>
    )
  }

  if (isError && !state) {
    return (
      <div>
        {header}
        {/* "controlplane", one word, because that is the word every other error
            surface in the console uses (List.tsx's ListError, Detail.tsx's
            DetailError) and an operator should not have to work out that the
            control plane and the controlplane are the same machine. */}
        {/* The retry is here rather than a pointer at the header's refresh
            icon: the state read does not poll, so this card is where the
            operator is looking when they want it asked again, and "refresh from
            the header" sent them hunting for an unlabelled glyph. */}
        <Notice
          tone="error"
          icon={AlertTriangle}
          title="could not load the desired state"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refetch()}
              disabled={isFetching}
              aria-busy={isFetching}
            >
              <RefreshCw
                aria-hidden
                className={cn(isFetching && 'animate-spin motion-reduce:animate-none')}
              />
              {isFetching ? 'retrying…' : 'try again'}
            </Button>
          }
        >
          the request to the controlplane failed; it may be unreachable.
        </Notice>
      </div>
    )
  }

  // What the empty answer says, and the reason it names the config repo where
  // the error above names the controlplane: this one is a state the operator can
  // fix, and the other one is not theirs.
  const nothingDeclared = (orphans: ReactNode) => (
    <div>
      {header}
      <Notice icon={FileText} title="nothing is declared for this machine">
        no profile in your config repo matches this agent, and it has no manual apply. once one
        does, the resources it declares show up here.
      </Notice>
      {orphans}
    </div>
  )

  // Defensive rather than reachable: a settled query with no error holds data.
  // It is here because the alternative to a branch is `state!` on every line
  // below, and the day this stops being unreachable that assertion is a crash
  // on the tab rather than this sentence.
  if (!state) return nothingDeclared(null)

  const orphans = state.orphans ?? []
  const unrecognised = unknownStateKinds(state)

  const sections: Section[] = buildStateSections(state).map((s) => ({
    ...s,
    rows: s.rows.map((row) => ({
      ...row,
      source: state.sources?.[row.id],
      outcome: state.outcomes?.[row.id],
    })),
  }))

  // Unreadable kinds count as declared state. Without them in this condition a
  // host converging one kind this bundle has never heard of and nothing else
  // read as a host with nothing declared at all - the console reporting its own
  // age as the operator's missing config.
  const declaresNothing = unrecognised.length === 0 && sections.every((s) => s.rows.length === 0)

  if (declaresNothing) {
    return nothingDeclared(
      orphans.length > 0 ? (
        <div className="mt-6">
          <StateOrphans orphans={orphans} />
        </div>
      ) : null,
    )
  }

  return (
    <div>
      {header}
      <StateSummary state={state} />
      <div className="space-y-6">
        {/* Above the sections, not below them: it qualifies everything that
            follows, and a caveat about completeness read after the list is a
            caveat an operator has already finished trusting. */}
        <StateUnrecognised kinds={unrecognised} />
        {sections.map(({ icon, label, rows }) => (
          <RowSection key={label} icon={icon} label={label} rows={rows} />
        ))}
        <StateOrphans orphans={orphans} />
      </div>
    </div>
  )
}
