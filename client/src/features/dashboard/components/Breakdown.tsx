import type { ReactNode } from 'react'
import { Cell, Pie, PieChart } from 'recharts'
import { CardTitle } from '@/components/ui/card'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'

// Categorical ramp: charts cycle the five --chart-* tokens so a slice's colour
// is consistent by position across every breakdown. Semantic status colour
// still lives in StatusBadge. A fleet with more than five distinct os strings
// repeats colours, so the legend beneath each donut, not the colour, is what
// identifies a slice.
const chartVar = (index: number) => `var(--chart-${(index % 5) + 1})`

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
export function PieBreakdown({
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
  const config = { count: { label: unit } } satisfies ChartConfig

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
        <p className="py-6 text-sm text-muted-foreground">no data.</p>
      ) : (
        <div className="-mt-2">
          {/* aria-hidden: recharts draws an unlabelled svg whose only readings
              are hover tooltips, and the legend below states every slice and
              its count in words. The chart is the picture of the list, not the
              other way round, so nothing is lost by keeping it out of the
              accessibility tree - and a screen reader is not read a pie. */}
          <ChartContainer aria-hidden config={config} className="mx-auto aspect-square max-h-44">
            <PieChart>
              <ChartTooltip content={<ChartTooltipContent nameKey="key" hideLabel />} />
              <Pie data={rows} dataKey="count" nameKey="key" innerRadius={45} strokeWidth={2}>
                {rows.map((row, index) => (
                  <Cell key={row.key} fill={chartVar(index)} />
                ))}
              </Pie>
            </PieChart>
          </ChartContainer>
          <ul className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-1.5 text-ui text-muted-foreground">
            {rows.map((row, index) => (
              <li key={row.key} className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: chartVar(index) }}
                />
                <span className="min-w-0 break-words">{row.key}</span>
                <span className="tabular-nums text-foreground">{row.count}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  )
}
