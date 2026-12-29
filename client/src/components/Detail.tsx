import { Fragment, memo, type ReactNode } from 'react'
import { Link, type LinkProps } from '@tanstack/react-router'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { CodeBlock } from '@/components/CodeBlock'
import type { CodeLanguage } from '@/lib/highlight'
import { useDetailTitle } from '@/lib/use-detail-title'
import { Skeleton } from '@/components/ui/skeleton'
import { labelClass } from '@/components/typography'

// Shared building blocks for the config detail pages (modules, profiles, values,
// reactors, orchestrations, schedules). They mirror the agent detail pages: a
// back link, a title row carrying the entity's badges, a one-line meta strip
// instead of a band of stat cards, and a wide two-column body, so the whole
// console reads the same way and every page uses the full content width.

// What a loading surface announces. The bare word "loading" is what every
// detail page used to say, which tells a screen reader that something is busy
// without saying which page it is standing on - and on a console where six
// surfaces poll, that is the one fact the announcement has to carry. `title`
// cannot do the job: while the entity loads there is no name yet, so the noun
// comes from the caller instead.
function loadingLabel(subject?: string) {
  return subject ? `loading ${subject}` : 'loading'
}

// The page chrome: back link, title row, meta strip, then the body.
export function DetailPage({
  backTo,
  backLabel,
  title,
  subject,
  badges,
  meta,
  actions,
  loading = false,
  documentTitle,
  children,
}: {
  backTo: LinkProps['to']
  backLabel: string
  title: ReactNode
  // The entity's name for the browser tab. Defaults to `title` when that is a
  // plain string; a page that dresses its title in markup passes the name here.
  documentTitle?: string
  // The noun this page is about, singular and lowercase ('agent', 'profile').
  // Only used to name the loading announcement.
  subject?: string
  badges?: ReactNode
  // The facts that used to sit in a card band above the page: rendered as one
  // dot-separated line under the title. Falsy entries drop out.
  meta?: ReactNode[]
  actions?: ReactNode
  // Renders the title as a placeholder while the entity loads, so a detail page
  // keeps its chrome (back link, tabs) instead of swapping the whole page for a
  // skeleton and shifting everything when the data lands.
  loading?: boolean
  children: ReactNode
}) {
  const facts = (meta ?? []).filter(Boolean)
  useDetailTitle(
    loading ? undefined : (documentTitle ?? (typeof title === 'string' ? title : undefined)),
  )

  return (
    // aria-busy on the container whose content is being swapped, not on the
    // placeholder: it is what tells assistive tech that the title and body it is
    // reading are not the final ones yet.
    <div aria-busy={loading}>
      {/* focus-ring because this is the first tab stop on every detail page
          and it had no visible focus at all - the browser's default outline is
          reset by preflight, so a keyboard user landing on the page could not
          see where they were. The arrow is hidden: the label already says
          where the link goes. */}
      <Link
        to={backTo}
        className="focus-ring mb-4 inline-flex items-center gap-1.5 rounded-sm text-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft aria-hidden className="size-4" />
        {backLabel}
      </Link>

      <div className="mb-1 flex flex-wrap items-center gap-2">
        {/* `loading` rather than letting a caller pass a Skeleton as `title`:
            the skeleton is a div, and a div inside an h1 is invalid - the
            heading is phrasing content only. This keeps the h1 in the outline
            (named for assistive tech) while the visible placeholder sits
            beside it. */}
        {loading ? (
          <>
            {/* role="status" on the wrapper rather than as a second sr-only node
                beside the h1: both would carry the same sentence, and a screen
                reader then reads it twice - once as the page's heading, once as
                the live region. One node is the name of the page and the
                announcement that it is loading, because here they are the same
                words. */}
            <div role="status" className="sr-only">
              <h1>{loadingLabel(subject)}</h1>
            </div>
            {/* aria-hidden spelled out even though ui/skeleton now defaults to
                it: that file is shadcn-generated and a regeneration would drop
                the default, and this is the one placeholder that stands where a
                page's name goes - a screen reader reading a blank node there
                instead of the status line above is the whole bug. */}
            <Skeleton aria-hidden className="h-7 w-64" />
          </>
        ) : (
          // data-verbatim because this title is the entity's own name - a
          // hostname, a module path, an operator's name - and index.css
          // lowercases every h1 as chrome. "web-01.EU" rendered as "web-01.eu"
          // is not a restyle, it is the console misreporting what the
          // controlplane told it.
          //
          // break-words rather than the `truncate` this carried. Truncating the
          // one string that says which entity the page is about, with no tooltip
          // and no second copy of it anywhere on the page, is clipping data with
          // no recourse - three separate page audits reported it. Nothing is
          // lost at the widths that matter: the row is `flex flex-wrap`, so a
          // typical name keeps its own line beside the badges and a long one
          // pushes them down and takes two lines instead of ending in an
          // ellipsis. min-w-0 stays because the h1 is still a flex child that
          // has to be allowed to yield.
          <h1 data-verbatim className="min-w-0 break-words text-xl font-semibold">
            {title}
          </h1>
        )}
        {badges}
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </div>

      {facts.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          {facts.map((fact, i) => (
            <Fragment key={i}>
              {i > 0 && (
                <span aria-hidden className="text-muted-foreground/40">
                  &middot;
                </span>
              )}
              {/* A div rather than a span: a loading page passes a Skeleton (a
                  div) as its one fact, and a div is not phrasing content, so it
                  had no business inside a span. inline-flex keeps the rendering
                  identical. min-w-0 and break-words so a fact carrying an
                  unbroken value - a reactor's subject pattern, a templated path,
                  a digest - wraps inside the strip rather than widening the
                  page. */}
              <div className="inline-flex min-w-0 items-center gap-1.5 break-words">{fact}</div>
            </Fragment>
          ))}
        </div>
      )}

      {children}
    </div>
  )
}

// The body: the primary content beside a narrower column of supporting facts.
// They stack on small screens and fill the width from lg up.
export function DetailColumns({ aside, children }: { aside: ReactNode; children: ReactNode }) {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-6">{children}</div>
      <div className="min-w-0 space-y-6">{aside}</div>
    </div>
  )
}

// The body for an entity with a handful of small facts and no dominant content
// (reactors, schedules): equal cards tiled across the width, so nothing is
// stranded in a narrow column next to empty space.
export function DetailGrid({ children }: { children: ReactNode }) {
  return <div className="grid items-start gap-6 md:grid-cols-2 xl:grid-cols-3">{children}</div>
}

// A titled group of related information.
export function DetailSection({
  label,
  action,
  children,
}: {
  label: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section className="min-w-0 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className={labelClass}>{label}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

// A divided key/value card. Pass DetailRows as children.
//
// The `dl` lives inside the Card rather than on it because DetailRow emits
// `dt`/`dd`, and those are only valid with a `dl` ancestor: without this every
// detail page in the console rendered orphaned definition terms, so the
// label/value pairing that is the whole point of these cards was invisible to
// assistive tech. HTML5 permits a `div` between `dl` and its `dt`/`dd`, which is
// exactly what DetailRow's row wrapper is, so no other markup has to change.
//
// `listClassName` replaces the divider default for the callers that lay their
// rows out on a shared key column instead (a subgrid, so a long parameter name
// and its default can both wrap). They previously supplied their own nested
// `dl`, which would now be a `dl` inside a `dl`.
export function DetailCard({
  children,
  className,
  listClassName,
}: {
  children: ReactNode
  className?: string
  listClassName?: string
}) {
  return (
    <Card className={cn('gap-0 p-0', className)}>
      <dl className={listClassName ?? 'divide-y divide-border'}>{children}</dl>
    </Card>
  )
}

// One label/value row inside a DetailCard.
export function DetailRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-sm">
      {/* min-w-0 rather than shrink-0: a long fact name (a templated path, a
          fully-qualified module) was pinned to max-content and then clipped by
          the Card's overflow, so the label an operator needed was the part that
          disappeared. It wraps now, and the value keeps its own min-w-0. */}
      <dt className="min-w-0 break-words text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right">{children}</dd>
    </div>
  )
}

// The line a section shows in place of content it does not have.
export function DetailEmpty({ children }: { children: ReactNode }) {
  return (
    <Card className="p-4 text-sm text-muted-foreground">
      <p>{children}</p>
    </Card>
  )
}

// A document, args payload, or other raw config, rendered as the same
// highlighted editor pane the documentation uses.
//
// memo because both props are primitives and the document is the biggest
// subtree on a detail page: the page re-renders on every poll of any query it
// reads, and TanStack's structural sharing hands back the same string when the
// document has not changed, so the pane (figure, chrome bar, highlighted body)
// can skip the render outright.
export const DetailCode = memo(function DetailCode({
  children,
  language,
}: {
  children: string
  language?: CodeLanguage
}) {
  return <CodeBlock code={children} language={language} />
})

// Which body a skeleton has to stand in for. The two are not interchangeable:
// this file's placeholder hardcoded the DetailColumns grid, so the DetailGrid
// pages (reactors, schedules) redrew from a wide column plus a narrow aside into
// equal tiles on the frame their data landed. A skeleton that does not match
// what replaces it is a layout jump, and a layout jump on a polling page is a
// click that lands on the wrong row.
export type DetailBodyLayout = 'columns' | 'grid'

// The body placeholders, laid out by the same DetailColumns/DetailGrid the real
// body uses rather than by a re-typed copy of their grid lines - which is how
// the two shapes drifted apart in the first place.
//
// aria-hidden, and with no announcement of its own: both callers below own the
// single role="status" for their surface, and six grey bars are not six things
// to read out.
function DetailSkeletonBody({ layout }: { layout: DetailBodyLayout }) {
  return (
    <div aria-hidden>
      {layout === 'grid' ? (
        <DetailGrid>
          <Skeleton className="h-44" />
          <Skeleton className="h-44" />
          <Skeleton className="h-44" />
        </DetailGrid>
      ) : (
        <DetailColumns aside={<Skeleton className="h-40" />}>
          <Skeleton className="h-64" />
        </DetailColumns>
      )}
    </div>
  )
}

// The loading and not-found states every detail page shares.
//
// `subject` names the announcement ('loading profile'); `layout` picks the body
// shape. Both are optional because twelve pages already render `<DetailSkeleton />`
// bare, and the columns layout is what they were getting.
export function DetailSkeleton({
  layout = 'columns',
  subject,
}: {
  layout?: DetailBodyLayout
  subject?: string
}) {
  return (
    <div aria-busy>
      <p role="status" className="sr-only">
        {loadingLabel(subject)}
      </p>
      {/* The chrome placeholders (back link, title, description) sit in their own
          block rather than sharing one space-y with the status line: space-y
          puts its margin on every child after the first, so the invisible
          sr-only line would have pushed 24px of air above the skeleton that the
          real page does not have - a gap the page closes when the data lands,
          which is the layout jump this whole component exists to avoid. */}
      <div aria-hidden className="mb-6 space-y-6">
        <Skeleton className="h-4 w-24" />
        <div className="space-y-2">
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-4 w-80" />
        </div>
      </div>
      <DetailSkeletonBody layout={layout} />
    </div>
  )
}

// The card a detail page shows when the fetch failed, as opposed to when the
// entity genuinely is not there. Every page that only branched on `!entity`
// told an operator their agent "may have been deregistered" while the real
// answer was that the controlplane did not answer.
//
// `backTo`/`backLabel` are optional and additive: this card replaces the whole
// page, back link included, so without them the operator's only way out of a
// failed detail page is the browser's back button. DetailNotFound has always
// offered the link; the two states differing on that was an accident of which
// one was written first.
//
// `onRetry`/`retrying` are the same shape as ListError's: optional, and the one
// action this state has besides leaving. Reloading the tab to ask again also
// throws away whatever tab and scroll position the operator was on.
export function DetailError({
  backTo,
  backLabel,
  onRetry,
  retrying = false,
  children,
}: {
  backTo?: LinkProps['to']
  backLabel?: string
  onRetry?: () => unknown
  retrying?: boolean
  children?: ReactNode
}) {
  return (
    // px-6: the sentences below are centred prose, and on a 360px phone the
    // Card's own padding is on CardContent, which this does not use - so the
    // copy ran edge to edge against the border.
    <Card className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <p className="font-medium">{children ?? 'could not load this page'}</p>
      <p className="text-sm text-muted-foreground">
        the request to the controlplane failed; it may be unreachable.
        {backTo && backLabel && (
          <>
            {' '}
            <Link to={backTo} className="prose-link">
              back to {backLabel}
            </Link>
          </>
        )}
      </p>
      {onRetry && (
        <Button
          variant="outline"
          size="sm"
          className="mt-2"
          onClick={() => void onRetry()}
          disabled={retrying}
          aria-busy={retrying}
        >
          <RefreshCw aria-hidden className={cn(retrying && 'animate-spin')} />
          retry
        </Button>
      )}
    </Card>
  )
}

// `hint` defaults to the git-source reason because that is true of every
// config object here (a profile, a value, a module is gone because the repo no
// longer declares it). It is a prop because it is emphatically not true of an
// agent, which goes missing by being deregistered - and the agent page telling
// an operator to go look at their repo sends them to the wrong place.
export function DetailNotFound({
  backTo,
  backLabel,
  hint = 'it may have been removed from the git source.',
  children,
}: {
  backTo: LinkProps['to']
  backLabel: string
  hint?: ReactNode
  children: ReactNode
}) {
  return (
    <Card className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <p className="font-medium">{children}</p>
      <p className="text-sm text-muted-foreground">
        {hint}{' '}
        <Link to={backTo} className="prose-link">
          back to {backLabel}
        </Link>
      </p>
    </Card>
  )
}

// The states a detail page can be in, rendered in the one order that reads
// correctly.
//
// Every detail page re-typed the same four branches, and their order is the
// whole correctness story. Branching on `!entity` before `isError` is what told
// an operator a profile "may have been removed from the git source" when the
// controlplane had simply not answered - the page cannot tell the difference,
// because a failed request and a deleted profile both leave `entity`
// undefined. Branching on `isError` before `isPending` reports a failure for a
// request still in flight. Typed out twelve times, some of them got it wrong,
// so the order lives here once and a page supplies only its nouns.
//
// `children` is a function of the loaded entity rather than a node, because a
// node has to be built by a page that has not yet checked whether the entity
// exists - the same mistake in a different shape, and the reason the branches
// were spread over a page in the first place. Here the entity arrives non-null
// or the branch never runs.
//
// The flags are plain booleans rather than a query result: half of these pages
// read two or three queries (a profile needs the modules and the fleet as well)
// and have to combine the flags themselves anyway, and taking a
// `UseQueryResult` would tie this to one query while hiding that fact. Pass
// `isPending`, never v5's `isLoading`, or a background refetch throws the page
// back to a skeleton.
export function DetailStates<T>({
  isPending,
  isError,
  entity,
  subject,
  backTo,
  backLabel,
  layout = 'columns',
  error,
  notFound,
  notFoundHint,
  onRetry,
  retrying,
  children,
}: {
  isPending: boolean
  isError: boolean
  // Offered on the error state only - see DetailError. Typically the page's
  // `refetch` (or a function refetching each failed query) and `isFetching`.
  onRetry?: () => unknown
  retrying?: boolean
  // Null or undefined is "loaded, and genuinely not there" - but only once
  // isPending and isError are both false, which is what this ordering
  // guarantees.
  //
  // A failed fetch wins over an entity still sitting in the cache, which is the
  // standard's order and deliberate: the alternative - keep the last good page
  // when a refetch fails - needs a stale marker on every card to be honest, and
  // no primitive here offers one. A detail page silently ten minutes out of date
  // is worse on an operations console than one saying the controlplane is
  // unreachable.
  entity: T | null | undefined
  // The noun, singular and lowercase: 'profile', 'agent'. Names the loading
  // announcement and the default copy for the other two states.
  subject: string
  backTo: LinkProps['to']
  backLabel: string
  // The body shape to stand in for while loading, so the page does not redraw
  // when the data lands.
  layout?: DetailBodyLayout
  // The defaults name the subject ('could not load this profile', 'profile not
  // found'); pass these where the page has a more specific sentence.
  error?: ReactNode
  notFound?: ReactNode
  // An agent goes missing by being deregistered, not by the repo dropping it -
  // see DetailNotFound, whose default is the git-source reason.
  notFoundHint?: ReactNode
  children: (entity: NonNullable<T>) => ReactNode
}) {
  if (isPending)
    return (
      // The chrome stays: a page that swaps itself for a bare skeleton takes the
      // back link and tabs with it, and an operator who cannot read the page
      // also cannot leave it.
      <DetailPage
        backTo={backTo}
        backLabel={backLabel}
        subject={subject}
        loading
        title=""
        // Every detail page in the console carries a meta strip, so the
        // placeholder carries one too - without it the body starts a line higher
        // than it finishes.
        meta={[<Skeleton aria-hidden className="h-4 w-72" />]}
      >
        <DetailSkeletonBody layout={layout} />
      </DetailPage>
    )

  if (isError)
    return (
      <DetailError backTo={backTo} backLabel={backLabel} onRetry={onRetry} retrying={retrying}>
        {error ?? `could not load this ${subject}`}
      </DetailError>
    )

  if (entity == null)
    return (
      <DetailNotFound backTo={backTo} backLabel={backLabel} hint={notFoundHint}>
        {notFound ?? `${subject} not found`}
      </DetailNotFound>
    )

  return children(entity)
}
