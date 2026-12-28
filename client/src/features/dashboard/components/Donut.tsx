import { memo, useMemo } from 'react'
import { Cell, Pie, PieChart } from 'recharts'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@/components/ui/chart'
import { chartVar } from './chart-colors'

// The recharts half of PieBreakdown, in a module of its own so it can be loaded
// with React.lazy. This file and ui/chart are the only importers of recharts in
// the console, and recharts is by some distance the heaviest thing the dashboard
// route pulled in: statically imported, every byte of it sat in the route chunk
// and had to be fetched and parsed before the stat band, the preview table or
// any panel could paint - for three donuts that cannot draw anything until the
// fleet read answers anyway. Split out, the page paints on its own chunk and the
// chart chunk loads beside the fleet request.
//
// Default export because that is what React.lazy resolves.
export default memo(function Donut({
  rows,
  unit,
}: {
  rows: { key: string; count: number }[]
  unit: string
}) {
  // ChartContainer puts the config into a context, so a fresh object each render
  // re-renders every consumer under it (the tooltip included) even when nothing
  // changed.
  const config = useMemo(() => ({ count: { label: unit } }) satisfies ChartConfig, [unit])

  return (
    // aria-hidden: recharts draws an unlabelled svg whose only readings are
    // hover tooltips, and the legend below states every slice and its count in
    // words. The chart is the picture of the list, not the other way round, so
    // nothing is lost by keeping it out of the accessibility tree - and a screen
    // reader is not read a pie.
    <ChartContainer aria-hidden config={config} className="mx-auto aspect-square max-h-44">
      <PieChart>
        <ChartTooltip content={<ChartTooltipContent nameKey="key" hideLabel />} />
        {/* No animation. The fleet read polls every ten seconds, and recharts
            re-runs its sweep - a requestAnimationFrame loop re-rendering every
            sector for over a second - on each new data array, so a fleet whose
            status counts move was animating three donuts on a loop on the page
            left open on a wall screen. The counts are the reading; the sweep
            carried nothing. */}
        <Pie
          data={rows}
          dataKey="count"
          nameKey="key"
          innerRadius={45}
          strokeWidth={2}
          isAnimationActive={false}
        >
          {rows.map((row, index) => (
            <Cell key={row.key} fill={chartVar(index)} />
          ))}
        </Pie>
      </PieChart>
    </ChartContainer>
  )
})
