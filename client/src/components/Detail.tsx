import { Fragment, type ReactNode } from 'react'
import { Link, type LinkProps } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import { CodeBlock } from '@/components/CodeBlock'
import type { CodeLanguage } from '@/lib/highlight'
import { Skeleton } from '@/components/ui/skeleton'
import { labelClass } from '@/components/typography'

// Shared building blocks for the config detail pages (modules, profiles, values,
// reactors, orchestrations, schedules). They mirror the agent detail pages: a
// back link, a title row carrying the entity's badges, a one-line meta strip
// instead of a band of stat cards, and a wide two-column body, so the whole
// console reads the same way and every page uses the full content width.

// The page chrome: back link, title row, meta strip, then the body.
//
// `title` and `loading` are a discriminated pair rather than two independent
// props: with `loading` set the title is never rendered (the placeholder takes
// its place), so the only consumer was passing `title=""` to satisfy a type that
// still demanded it - which reads as "this page has an empty title" rather than
// "there is no title yet". Split like this, the signature says which props are
// live in which mode.
type DetailPageProps = {
  backTo: LinkProps['to']
  backLabel: string
  badges?: ReactNode
  // The facts that used to sit in a card band above the page: rendered as one
  // dot-separated line under the title. Falsy entries drop out.
  meta?: ReactNode[]
  actions?: ReactNode
  children: ReactNode
} & (
  | { loading?: false; title: ReactNode }
  // Renders the title as a placeholder while the entity loads, so a detail page
  // keeps its chrome (back link, tabs) instead of swapping the whole page for a
  // skeleton and shifting everything when the data lands.
  | { loading: true; title?: ReactNode }
)

export function DetailPage({
  backTo,
  backLabel,
  title,
  badges,
  meta,
  actions,
  loading = false,
  children,
}: DetailPageProps) {
  const facts = (meta ?? []).filter(Boolean)

  return (
    <div>
      {/* focus-ring, because this is the one navigation affordance in the
          console that was still falling back to the UA outline: every other
          hand-built interactive element in this layer (a list row link, an
          inventory row, the header's controls) says focus-ring or
          focus-ring-inset, and the utility exists so ring weight does not change
          as you tab. This link is on every detail page in the console. */}
      <Link
        to={backTo}
        className="focus-ring mb-4 inline-flex items-center gap-1.5 rounded-sm text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" />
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
            <h1 className="sr-only">loading</h1>
            <Skeleton className="h-7 w-64" />
          </>
        ) : (
          <h1 className="min-w-0 truncate text-xl font-semibold">{title}</h1>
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
              <span className="inline-flex items-center gap-1.5">{fact}</span>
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
// A document rendered on a detail page - a profile's HCL, a module's body.
//
// Capped and numbered, which a bare CodeBlock is not. These are whole files, not
// the short samples the documentation page shows: an operator reading a 400-line
// profile needs a line to refer to, and without a cap the page's own controls
// end up several screens below a document nobody scrolled to the end of.
export function DetailCode({ children, language }: { children: string; language?: CodeLanguage }) {
  return <CodeBlock code={children} language={language} maxHeight="32rem" lineNumbers />
}

// The loading and not-found states every detail page shares.
//
// The body renders through DetailColumns/DetailGrid rather than re-typing their
// grids: the skeleton used to carry its own copy of
// `lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]` as a string literal, so the
// placeholder and the page it stands in for could drift apart silently. Worse,
// the pages built on DetailGrid (reactors, schedules - three tiles across)
// called this same skeleton and showed a two-column placeholder that relaid out
// into three the moment the data landed, which is the shift a skeleton exists to
// avoid. `layout` is which of the two bodies the page uses.
export function DetailSkeleton({ layout = 'columns' }: { layout?: 'columns' | 'grid' }) {
  return (
    <div className="space-y-6">
      <Skeleton className="h-4 w-24" />
      <div className="space-y-2">
        <Skeleton className="h-7 w-64" />
        <Skeleton className="h-4 w-80" />
      </div>
      {layout === 'grid' ? (
        <DetailGrid>
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
          <Skeleton className="h-40" />
        </DetailGrid>
      ) : (
        <DetailColumns aside={<Skeleton className="h-40" />}>
          <Skeleton className="h-64" />
        </DetailColumns>
      )}
    </div>
  )
}

// The card a detail page shows when the fetch failed, as opposed to when the
// entity genuinely is not there. Every page that only branched on `!entity`
// told an operator their agent "may have been deregistered" while the real
// answer was that the controlplane did not answer.
//
// `backTo`/`backLabel` are the same pair DetailNotFound takes, and they are here
// because without them this component was one prop short of usable: a page that
// wanted to report a failed fetch *and* leave the operator somewhere to go could
// not use it, so seven detail pages rebuilt this card by hand and the copy
// drifted into five wordings of the same sentence ("the request to the
// controlplane failed", "the controlplane did not answer", "the controlplane
// did not respond"). Six of the copies also wrote the link as
// `underline underline-offset-4`, re-typing the prose-link utility.
//
// The two are typed as a pair rather than as two optionals: a back link with no
// destination and a destination with no name are both broken, and neither should
// be expressible.
type BackLink =
  { backTo: LinkProps['to']; backLabel: string } | { backTo?: never; backLabel?: never }

export function DetailError({ backTo, backLabel, children }: BackLink & { children?: ReactNode }) {
  return (
    <Card className="flex flex-col items-center gap-2 py-16 text-center">
      <p className="font-medium">{children ?? 'could not load this page'}</p>
      <p className="text-sm text-muted-foreground">
        the request to the controlplane failed; it may be unreachable.
        {backTo && (
          <>
            {' '}
            <Link to={backTo} className="prose-link">
              back to {backLabel}
            </Link>
          </>
        )}
      </p>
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
    <Card className="flex flex-col items-center gap-2 py-16 text-center">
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
