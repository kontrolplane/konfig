import { lazy, memo, Suspense, type ReactNode } from 'react'
import { CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { chartVar } from './chart-colors'

// The donut itself, loaded on demand: recharts is the heaviest dependency the
// dashboard has and nothing else in the console uses it (see Donut.tsx). The
// import is started here, when this module is evaluated, rather than on first
// render - the request then goes out alongside the page's own queries instead of
// after the fleet read answers, so by the time there are counts to draw the
// chunk is normally already in hand and the fallback below never shows.
//
// The preload's failure is swallowed on purpose: lazy() makes its own import()
// on first render, which resolves from the module map when the preload worked
// and is a fresh attempt when it did not, so a network blip at page load is not
// an unhandled rejection and not a broken panel either.
const loadDonut = () => import('./Donut')
loadDonut().catch(() => {})
const Donut = lazy(loadDonut)

// StatBand joins its cells into one connected surface: a single Card outline
// wrapping a hairline grid (gap-px over bg-border), so a row reads as one panel
// split into cells rather than floating cards.
// A chart cell for use inside one of those bands: title, optional caption, and
// body.
export function Panel({
  title,
  description,
  busy,
  children,
}: {
  title: string
  description?: ReactNode
  busy?: boolean
  children: ReactNode
}) {
  return (
    <div aria-busy={busy} className="flex flex-col bg-card">
      <div className="px-5 pb-2 pt-4">
        {/* h2: these panels sit directly under the page title, and nothing
            claims a level in between. CardTitle asChild rather than a bare h2,
            because the class list it used to re-type here is the one the panel
            titles beside it get from the component. */}
        <CardTitle asChild>
          <h2>{title}</h2>
        </CardTitle>
        <p className="text-ui text-muted-foreground">{description ?? ' '}</p>
      </div>
      <div className="px-5 pb-4">{children}</div>
    </div>
  )
}

// A donut breakdown, used for every distribution panel. Slices are coloured by
// position via chartVar, with a wrapping legend beneath listing each category.
//
// `loading` is a state of its own rather than an empty `rows`, and it is the
// whole point of this component having states at all: an empty breakdown says
// "this fleet runs nothing", and it must not be what a fleet read that has not
// answered yet looks like.
//
// memo'd because the page around it re-renders on every poll of three queries,
// and the rows it is handed are memoised against the fleet read: with nothing
// changed, three panels and their legends skip the render entirely.
export const PieBreakdown = memo(function PieBreakdown({
  title,
  description,
  rows,
  unit = 'agents',
  loading = false,
}: {
  title: string
  description?: ReactNode
  rows: { key: string; count: number }[]
  unit?: string
  loading?: boolean
}) {
  const total = rows.reduce((sum, row) => sum + row.count, 0)

  return (
    <Panel
      title={title}
      // The captions count the rows ("3 systems in the fleet"), so while the
      // fleet is still being read the honest caption is none: the reserved
      // blank line below keeps the panel's height either way.
      description={loading ? undefined : description}
      busy={loading || undefined}
    >
      {loading ? (
        <div className="-mt-2">
          {/* The donut's own footprint and one legend line, so the band does not
              grow under the cursor when the counts land - a layout shift on a
              page that polls every ten seconds is a click landing on the wrong
              row.

              No role="status" of its own: three of these draw at once beside a
              band of four more placeholders, and seven live regions announcing
              in turn is the noise §2 exists to stop (the same call
              `InventoryRow` makes). aria-busy on the panel says it, and the
              sr-only word is read when the reader arrives at the panel. The
              bars themselves need no aria-hidden here - ui/skeleton carries it
              for every call site. */}
          <Skeleton className="mx-auto size-44 max-w-full rounded-full" />
          <div className="mt-4 flex justify-center gap-4">
            <Skeleton className="h-4 w-16" />
            <Skeleton className="h-4 w-16" />
          </div>
          <span className="sr-only">loading</span>
        </div>
      ) : rows.length === 0 ? (
        // Unreachable from the dashboard today - a fleet of zero is a
        // whole-page state - but "no data." was a sentence about the chart
        // rather than the fleet, and the day a breakdown is drawn over a
        // filtered list it is the one an operator would read.
        <p className="py-6 text-center text-sm text-muted-foreground">
          no {unit} to break down yet.
        </p>
      ) : (
        <div className="-mt-2">
          {/* The fallback is the loading state's own donut placeholder, at
              the chart's height, so the band does not move when the chunk
              lands. */}
          <Suspense fallback={<Skeleton className="mx-auto size-44 max-w-full rounded-full" />}>
            <Donut rows={rows} unit={unit} />
          </Suspense>
          {/* The legend is the chart's accessible summary - the donut itself
              is aria-hidden (see Donut.tsx) - so it is labelled as one: a
              screen reader arriving here hears which breakdown this is and
              then every slice with its count, rather than an anonymous list
              of words and numbers under a heading two panels share a shape
              with. */}
          <ul
            aria-label={`${title}, ${total.toLocaleString()} ${unit}`}
            className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1.5 text-ui text-muted-foreground"
          >
            {rows.map((row, index) => (
              <li key={row.key} className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: chartVar(index) }}
                />
                <span className="min-w-0 break-words">{row.key}</span>
                <span className="tabular-nums text-foreground">{row.count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  )
})
