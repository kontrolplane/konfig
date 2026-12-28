// Categorical ramp: charts cycle the five --chart-* tokens so a slice's colour
// is consistent by position across every breakdown. Semantic status colour
// still lives in StatusBadge. A fleet with more than five distinct os strings
// repeats colours, so the legend beneath each donut, not the colour, is what
// identifies a slice.
//
// A module of its own because both halves of a breakdown read it - the legend
// in Breakdown and the slices in the lazily loaded Donut - and the legend must
// not import the chart chunk to learn a colour.
export const chartVar = (index: number) => `var(--chart-${(index % 5) + 1})`
