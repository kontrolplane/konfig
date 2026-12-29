import { memo, useCallback, useMemo } from 'react'
import { cn, relativeTime } from '@/lib/utils'

// A converge timeline: one lane per agent, laid out on a real time axis.
//
// This replaces a line chart that plotted the same data. The chart was the wrong
// instrument, and not by a little: a converge is a discrete event, so a line
// interpolating between two of them draws fleet states that never existed, and
// summing counts across agents meant a spike told an operator that something
// changed somewhere without saying where. Both are fatal on the page whose job
// is "what is my fleet doing".
//
// Every converge is drawn, including the unchanged ones, but not as a mark: the
// lane is one continuous line whose colour is the state the host was in, green
// while it was converging clean, red across a stretch it was failing, blue where
// it changed something. A segment therefore takes the colour of the converge
// that opened it, because that is the state that held until the next one
// reported.
//
// Discrete marks said the same thing with more ink and less meaning - a row of
// evenly spaced dots reads as "here are some events" when the useful question is
// "what state has this host been in, and since when". The line answers that
// without being read.
//
// A stretch with no converges at all is left as bare rail rather than being
// coloured through, so an agent that stopped reporting does not get a long
// confident green line drawn across its silence. That is judged against the
// lane's own median interval, so a host converging every thirty seconds and one
// converging every hour both get held to their own normal.

export interface ConvergeMark {
  id: string
  // Lane label. A hostname where the caller can resolve one - an agent id is a
  // poor thing to ask someone to recognise down the side of a chart.
  agent: string
  time: string
  changed: number
  failed: number
  unchanged: number
  // Reports from agents predating a separate skipped count omit this; the
  // failure count already includes those, so undefined and 0 read the same.
  skipped?: number
}

type Outcome = 'failed' | 'skipped' | 'changed' | 'unchanged'

// A converge is filed under the worst thing that happened in it: a run that
// changed nine resources and failed one is a failure, because that is the one an
// operator has to do something about.
//
// A skip outranks a change for the same reason. `Verdict` in the generated types
// is exhaustive - changed, unchanged, skipped, failed - and a skip is the one
// verdict that means declared work did not happen: a requisite was unmet or a
// guard (`unless`, `only_if`, `creates`) said not now. A change is the system
// working. So a run that changed nine and skipped one is filed as skipped,
// because the skip is the line an operator has to go read.
//
// This field was declared here and then never read, which collapsed a skip into
// the unchanged colour - the one distinction the product docs are explicit
// about, because an unchanged resource is a converge that confirmed the host was
// already right, and a skipped one is a converge that did not look.
function outcomeOf(mark: ConvergeMark): Outcome {
  if (mark.failed > 0) return 'failed'
  if ((mark.skipped ?? 0) > 0) return 'skipped'
  if (mark.changed > 0) return 'changed'
  return 'unchanged'
}

const RANK: Record<Outcome, number> = { unchanged: 0, changed: 1, skipped: 2, failed: 3 }

// The colour each outcome draws its segment in, and the word that carries the
// same meaning for anyone not reading the colours. Kept as one table so the
// legend, the lane and the read-out below cannot disagree about which is which.
//
// Foreground-tuned tokens used as a solid fill is deliberate and allowed here:
// these are 4px rules, non-text UI, where the tokens' ~5.2:1 against
// `--background` is comfortably past the 3:1 that applies.
const OUTCOME: Record<Outcome, { className: string; word: string }> = {
  unchanged: { className: 'bg-success', word: 'unchanged' },
  changed: { className: 'bg-info', word: 'changed' },
  skipped: { className: 'bg-warning', word: 'skipped' },
  failed: { className: 'bg-destructive', word: 'failed' },
}

const MIN_SPAN_MS = 15 * 60 * 1000
const TICKS = 5
const DEFAULT_MAX_LANES = 8

// How many bare lanes stand in for the fleet before anything has reported. Three
// is enough for the row of rails to read as lanes rather than as a stray rule,
// and few enough that the panel does not collapse when one real agent replaces
// them.
const EMPTY_LANES = 3

// How many positions a lane is divided into. An agent converging every half hour
// for a week puts ~350 marks in a lane, which on an 800px track is one every two
// pixels - a smear, not a timeline. Marks are collapsed into this many slots so
// no two glyphs can ever land closer than roughly one percent of the track, and
// a slot holding several converges reports all of them in its tooltip.
//
// The cost is that a glyph sits at its slot's centre rather than at its exact
// instant, so position is quantised to a hundredth of the window. That is the
// right trade for this view: it is read for density and pattern, and the exact
// timestamps are a hover away.
const SLOTS = 96

interface Slot {
  index: number
  marks: ConvergeMark[]
  outcome: Outcome
  touched: number
}

// A stretch of the lane that was in one state, as fractions of the track.
interface Segment {
  from: number
  to: number
  outcome: Outcome
}

interface Lane {
  agent: string
  slots: Slot[]
  segments: Segment[]
  hasFailure: boolean
  // Fractions of the track the agent actually reported across, so the rail can
  // stop where the reporting does.
  from: number
  to: number
  latest: string
  total: number
  // How many slots landed on each demanding outcome, for the sr-only read-out.
  // Counted once while the slots are built rather than with three `.filter`
  // passes per lane on every render of the panel.
  failedSlots: number
  changedSlots: number
  skippedSlots: number
}

// The formatters are built once and reused. `toLocaleDateString` with options
// constructs a fresh Intl.DateTimeFormat on every call, which is the expensive
// part of formatting a date (locale data resolution), and the axis asked for
// five of them on every render. Lazy rather than at import so a module that
// only imports the types pays nothing, and the output is identical: with any
// date or time component named, neither method adds defaults of its own.
let dayFormat: Intl.DateTimeFormat | undefined
let clockFormat: Intl.DateTimeFormat | undefined

function formatTick(ms: number, spanMs: number) {
  // Past a day and a half, clock times repeat and stop identifying a point;
  // switch the axis to dates rather than render four indistinguishable 09:00s.
  if (spanMs >= 36 * 60 * 60 * 1000) {
    dayFormat ??= new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' })
    return dayFormat.format(ms)
  }
  clockFormat ??= new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' })
  return clockFormat.format(ms)
}

// Same reasoning as the formatters: `a.localeCompare(b)` with no locale
// argument is this collator's compare, resolved again on every comparison of
// the lane sort.
let laneCollator: Intl.Collator | undefined

// The window as a phrase for the header, so the axis does not have to be read
// to know whether this is twenty minutes or a fortnight.
function formatSpan(spanMs: number) {
  const minutes = Math.round(spanMs / 60000)
  if (minutes < 90) return `last ${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 36) return `last ${hours}h`
  return `last ${Math.round(hours / 24)}d`
}

// Where the line stops rather than colouring through.
//
// A fixed threshold cannot work here: the same number would call a host that
// converges hourly permanently silent, or never notice a thirty-second agent
// going away for an afternoon. So each lane is held to its own normal - the
// median gap between its converges - and only a gap several times that reads as
// silence. The floor keeps a lane with one or two converges from deciding that
// its single interval is the law.
const SILENCE_FACTOR = 3

function silenceThreshold(slots: Slot[]): number {
  if (slots.length < 3) return Number.POSITIVE_INFINITY
  const gaps: number[] = []
  for (let i = 1; i < slots.length; i += 1) gaps.push(slots[i].index - slots[i - 1].index)
  gaps.sort((a, b) => a - b)
  const median = gaps[Math.floor(gaps.length / 2)]
  return Math.max(median * SILENCE_FACTOR, 2)
}

// One segment per converge, running from it to the next: the state it reported
// is the state that held until something else reported. The last one is given a
// single slot of width so the most recent converge is visible rather than being
// a zero-width line at the end of the lane.
function toSegments(slots: Slot[]): Segment[] {
  const threshold = silenceThreshold(slots)
  const segments: Segment[] = []

  for (let i = 0; i < slots.length; i += 1) {
    const slot = slots[i]
    const next = slots[i + 1]
    const gap = next ? next.index - slot.index : 1
    if (gap > threshold) continue
    segments.push({
      from: slot.index / SLOTS,
      to: (slot.index + gap) / SLOTS,
      outcome: slot.outcome,
    })
  }

  return segments
}

// Group marks by agent, then collapse each lane's marks into slots.
//
// `instants` is `marks[i].time` already parsed, index for index. The caller
// needs every instant anyway to find the window's start, and parsing an ISO
// string is the single most expensive step per mark, so it is done once there
// rather than once there and again here. The dashboard feeds this from a live
// stream and recomputes on every arriving converge.
function toLanes(marks: ConvergeMark[], instants: number[], start: number, span: number): Lane[] {
  // Indices rather than marks, so each entry can find its parsed instant.
  const byAgent = new Map<string, number[]>()
  for (let i = 0; i < marks.length; i += 1) {
    const agent = marks[i].agent
    const existing = byAgent.get(agent)
    if (existing) existing.push(i)
    else byAgent.set(agent, [i])
  }

  const lanes: Lane[] = []
  for (const [agent, entries] of byAgent) {
    const bySlot = new Map<number, ConvergeMark[]>()
    let from = 1
    let to = 0
    // Seeded empty and compared on the parsed instant, not on the string.
    //
    // Two things went wrong with `latest = entries[0].time` plus a string
    // comparison. A mark whose time the agent could not format sorted above
    // every real one ("not-a-date" > "2026-.." lexically), so a single bad
    // timestamp anywhere in a lane made its whole read-out say "last converge
    // unknown". And an agent reporting "+02:00" rather than "Z" compared as
    // text against a "Z" sibling for the same instant and won or lost by its
    // first digit. `bySlot.size === 0` below drops a lane with no parseable
    // mark at all, so this is never left empty on a lane that renders.
    let latest = ''
    let latestAt = Number.NEGATIVE_INFINITY

    for (const i of entries) {
      const mark = marks[i]
      const at = instants[i]
      if (!Number.isFinite(at)) continue
      // Clamped rather than dropped: an agent whose clock runs a minute ahead of
      // the controlplane should pile up on the right edge, not vanish from its
      // own lane.
      const fraction = Math.min(1, Math.max(0, (at - start) / span))
      const index = Math.min(SLOTS - 1, Math.floor(fraction * SLOTS))
      const slot = bySlot.get(index)
      if (slot) slot.push(mark)
      else bySlot.set(index, [mark])
      if (fraction < from) from = fraction
      if (fraction > to) to = fraction
      if (at > latestAt) {
        latestAt = at
        latest = mark.time
      }
    }

    if (bySlot.size === 0) continue

    // One pass per slot for both its worst outcome and its touched count, and
    // the lane's per-outcome tallies gathered on the way past rather than by
    // filtering the finished slots again.
    const slots: Slot[] = []
    let failedSlots = 0
    let changedSlots = 0
    let skippedSlots = 0
    for (const [index, slotMarks] of bySlot) {
      let outcome: Outcome = 'unchanged'
      let touched = 0
      for (const mark of slotMarks) {
        const own = outcomeOf(mark)
        if (RANK[own] > RANK[outcome]) outcome = own
        touched += mark.changed + mark.failed
      }
      if (outcome === 'failed') failedSlots += 1
      else if (outcome === 'changed') changedSlots += 1
      else if (outcome === 'skipped') skippedSlots += 1
      slots.push({ index, marks: slotMarks, outcome, touched })
    }
    slots.sort((a, b) => a.index - b.index)

    lanes.push({
      agent,
      slots,
      segments: toSegments(slots),
      hasFailure: failedSlots > 0,
      from,
      to,
      latest,
      total: entries.length,
      failedSlots,
      changedSlots,
      skippedSlots,
    })
  }

  // Failures first, then alphabetically - deliberately not by recency. This is a
  // live view on the dashboard, and ordering by last-seen would make every
  // arriving event reshuffle the rows under the reader's eyes. Alphabetical
  // within each group means a lane only ever moves when its failure state
  // changes, which is a move worth noticing.
  laneCollator ??= new Intl.Collator()
  const collator = laneCollator
  return lanes.sort((a, b) => {
    if (a.hasFailure !== b.hasFailure) return a.hasFailure ? -1 : 1
    return collator.compare(a.agent, b.agent)
  })
}

// The bare lanes drawn before anything has reported. A module constant rather
// than rebuilt each render, so the memoised rails below see the same array on
// every render of a waiting panel and skip reconciling it.
const EMPTY: Lane[] = Array.from({ length: EMPTY_LANES }, (_, i) => ({
  agent: `empty-${i}`,
  slots: [],
  segments: [],
  hasFailure: false,
  from: 0,
  to: 0,
  latest: '',
  total: 0,
  failedSlots: 0,
  changedSlots: 0,
  skippedSlots: 0,
}))

export interface ConvergeTimelineProps {
  marks: ConvergeMark[]
  // Injectable so the component is testable and so a caller already holding a
  // clock does not disagree with this one about where "now" is.
  now?: number
  maxLanes?: number
  // A single-agent page already says which agent it is in its heading; the lane
  // label there would be the same word twice, and the track can have the room.
  showLaneLabels?: boolean
  className?: string
  emptyMessage?: string
  // The query's first load and its failure, so the three readings a bare
  // instrument can have stay three readings. Optional because a caller that
  // already branches on them outside the panel passes neither, and because
  // every existing call site does exactly that.
  //
  // Without these, "the controlplane did not answer" and "your fleet has never
  // converged" were the same sentence over the same bare rails - the collapse
  // §1 exists to prevent, and the one that sends an operator to audit a
  // konfig.hcl that is fine while the broken thing says nothing.
  isPending?: boolean
  isError?: boolean
}

// Memoised: both callers hold `marks` in a useMemo, and the pages around them
// re-render for reasons that have nothing to do with converges - the agent
// page's history pagination and filter toggles, the dashboard's stream badge
// and agent list refetches. Each of those used to reconcile every lane, tick
// and segment (several hundred nodes at eight lanes) to produce the same DOM.
export const ConvergeTimeline = memo(function ConvergeTimeline({
  marks,
  now,
  maxLanes = DEFAULT_MAX_LANES,
  showLaneLabels = true,
  className,
  emptyMessage = 'waiting for converge activity…',
  isPending = false,
  isError = false,
}: ConvergeTimelineProps) {
  // The layout depends on the marks and the clock only. `maxLanes` is a slice
  // of the result, so it is applied below rather than listed here, where a
  // change to it would have re-parsed and re-laid-out every lane.
  const layout = useMemo(() => {
    const end = now ?? Date.now()
    // One parse per mark, shared with toLanes, and the minimum found in the
    // same loop. `Math.min(...times)` spread the whole array onto the call
    // stack, which throws a RangeError past roughly a hundred thousand
    // arguments - a ceiling a long history page would eventually find.
    const instants = new Array<number>(marks.length)
    let earliest = Number.POSITIVE_INFINITY
    for (let i = 0; i < marks.length; i += 1) {
      const at = new Date(marks[i].time).getTime()
      instants[i] = at
      if (at < earliest) earliest = at
    }
    if (!Number.isFinite(earliest)) earliest = end
    // A fleet that converged twice in the last two minutes would otherwise get a
    // two-minute axis, where a single scheduling jitter reads as a huge gap.
    const start = end - earliest < MIN_SPAN_MS ? end - MIN_SPAN_MS : earliest
    const span = Math.max(end - start, 1)

    return {
      span,
      lanes: toLanes(marks, instants, start, span),
      // Labels are formatted here, once per layout, rather than in the render
      // body where every re-render formatted all five again.
      ticks: Array.from({ length: TICKS }, (_, i) => {
        const fraction = i / (TICKS - 1)
        return { fraction, label: formatTick(start + span * fraction, span) }
      }),
    }
  }, [marks, now])

  const model = useMemo(
    () => ({
      span: layout.span,
      ticks: layout.ticks,
      lanes: layout.lanes.slice(0, maxLanes),
      hidden: Math.max(0, layout.lanes.length - maxLanes),
    }),
    [layout, maxLanes],
  )

  // Branched in §1's order - pending, then error, then empty - because any
  // other order shows the wrong reading: `marks` is `[]` while the query is
  // still in flight and again when it has failed, so testing emptiness first
  // tells an operator their fleet has never converged when the truth is that
  // the console has not been told yet, or has been refused.
  //
  // A background refetch is deliberately not a state here: these panels poll,
  // `isPending` is false throughout a refetch, and a panel that blanks every
  // five seconds is unreadable.
  const state: 'pending' | 'error' | 'empty' | 'data' = isPending
    ? 'pending'
    : isError
      ? 'error'
      : model.lanes.length === 0
        ? 'empty'
        : 'data'

  // Nothing to draw yet is still drawn: the instrument renders with bare rails
  // and a live axis, and the message sits over it. A line of centred text was a
  // different component in the same slot - the panel changed shape the moment
  // the first converge landed, and until then it said nothing about what was
  // going to appear there. Empty rails say "lanes, on a time axis" before there
  // is anything in them.
  //
  // All three non-data states use the same rails for the same reason: the shape
  // must not move between loading, failing and waiting, or a click aimed at a
  // lane lands somewhere else the instant the fetch resolves. Only the sentence
  // over them changes, and that sentence is the whole content of the panel.
  const empty = state !== 'data'
  const lanes = empty ? EMPTY : model.lanes

  // The label column is dropped entirely in the three non-data states, not just
  // zeroed. There is nothing to put in it - the lanes are synthetic and the
  // label below is already blank while `empty` - so it was reserving 100.8px of
  // `w-28` plus a 10.8px `gap-3` for nothing and starting the rails ~111px in.
  // On the dashboard's converge activity panel that is most of a narrow grid
  // cell: the instrument that is the whole content of the panel in that state
  // was drawn across two thirds of it, indented for no reason.
  //
  // Not `w-0`: a zero-width flex child still takes the row's gap, so the rails
  // would have kept a 10.8px offset. Removing the child leaves one flex item
  // and no gap to apply.
  //
  // What must not move between states is the *lane* geometry - row height, lane
  // count, the axis - and none of that changes. The left edge of the rails does
  // shift at the moment the first converge lands, which is the trade: the
  // alternative is a permanent empty gutter on every dashboard that is waiting.
  const showLabels = showLaneLabels && !empty

  // Stable per span, so the memoised Rails still skips a re-render that changes
  // nothing it draws.
  const span = model.span
  const laneSummary = useCallback((lane: Lane) => describeLane(lane, span), [span])

  return (
    <div className={className} aria-busy={state === 'pending' || undefined}>
      <div className="mb-3 flex items-center justify-between gap-4">
        <Legend />
        <span className="shrink-0 text-2xs text-muted-foreground">{formatSpan(model.span)}</span>
      </div>

      {/* The message is a sibling of the chrome rather than inside it: the rails
          and the axis are decoration an assistive reader has no use for, but the
          one sentence explaining why they are bare is the whole content of the
          panel in this state. */}
      <div className="relative">
        {empty && (
          <p
            // Only the pending message is announced, and as one node rather
            // than one per rail. The empty and error sentences are content a
            // reader navigates to, not events - §2's rule, and wrapping the
            // error in a live region would interrupt whatever else is being
            // read every time the poll fails again.
            role={state === 'pending' ? 'status' : undefined}
            className={cn(
              'pointer-events-none absolute inset-x-0 top-8 z-10 text-center text-ui',
              // Tinted, not solid: these tokens are foreground colours, so the
              // sentence takes the colour and the surface stays `bg-card`.
              state === 'error' ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            <span className="bg-card px-2">
              {state === 'pending'
                ? 'loading converge activity…'
                : state === 'error'
                  ? 'could not load converge activity. the controlplane did not answer.'
                  : emptyMessage}
            </span>
          </p>
        )}
        <Rails
          lanes={lanes}
          ticks={model.ticks}
          showLabels={showLabels}
          laneSummary={empty ? undefined : laneSummary}
        />

        {/* Outside the aria-hidden chrome: this is the only statement that the
            fleet is larger than what is drawn, and the sr-only read-out below
            enumerates the drawn lanes only. Inside, a screen reader was told
            about two agents and never that eight more existed. */}
        {model.hidden > 0 && (
          <p className="mt-3 text-2xs text-muted-foreground">
            {model.hidden} more {model.hidden === 1 ? 'agent' : 'agents'} not shown
          </p>
        )}
      </div>

      {/* The only place the counts are stated in words for anyone not reading
          the colours: the lane's hover title says the same sentence, but a
          title is pointer-only. Both come from describeLane, so they stay in
          step with each other; keep that in step with what the lane draws. */}
      <ul className="sr-only">
        {model.lanes.map((lane) => (
          <li key={lane.agent}>{describeLane(lane, model.span)}</li>
        ))}
      </ul>
    </div>
  )
})

interface Tick {
  fraction: number
  label: string
}

// One lane in words: the sr-only read-out's line, and the hover title on the
// lane's track. Plain text rather than JSX so both can use it.
function describeLane(lane: Lane, span: number): string {
  // Only stated when there were any. A trailing "and 0 skipped by a guard" on
  // every lane is noise a reader has to listen past eight times before
  // reaching the one lane it is true of.
  const skipped =
    lane.skippedSlots > 0 ? `, and ${lane.skippedSlots} where a guard skipped something` : ''
  return (
    `${lane.agent}: ${lane.total} converges in the ${formatSpan(span)}, in ` +
    `${lane.changedSlots} periods that changed something and ${lane.failedSlots} that failed` +
    `${skipped}. last converge ${relativeTime(lane.latest)}.`
  )
}

// The aria-hidden chrome: rails, segments and the axis. Its own memoised
// component because it is most of the panel's nodes and depends on three
// things only. The waiting panel passes the EMPTY constant and the layout's
// ticks, so a change to just the sentence over the rails (the dashboard swaps
// it as the stream connects and reconnects) re-renders that sentence and not
// the rails under it.
const Rails = memo(function Rails({
  lanes,
  ticks,
  showLabels,
  laneSummary,
}: {
  lanes: Lane[]
  ticks: Tick[]
  showLabels: boolean
  // Absent for the synthetic rails of the non-data states, which have nothing
  // to summarise; see the comment on the track.
  laneSummary?: (lane: Lane) => string
}) {
  // Only ever applied while labels are shown, which needs showLaneLabels, so
  // the `w-0` the outer component once chose for the other case never reached
  // the markup.
  const labelColumn = 'w-28'

  return (
    <div aria-hidden>
      <div className="space-y-1">
        {lanes.map((lane) => (
          <div key={lane.agent} className="flex items-center gap-3">
            {/* `title` on both halves of the lane, for the pointer reader the
                aria-hidden chrome otherwise leaves with only colours. The
                label column is w-28, so a real hostname (`web-01.eu-central-1
                .prod`) is an ellipsis by default, and this is the only place
                its full name is drawn. The track's title is the lane's line
                from the sr-only read-out, so the two cannot disagree. Native
                titles rather than a Tooltip: a tooltip per lane is a Radix
                root per lane on a panel that re-renders as converges stream
                in, and none of it is reachable by keyboard anyway - the
                read-out below is the keyboard and screen-reader path. */}
            {showLabels && (
              <div
                className={cn('shrink-0 truncate text-2xs text-muted-foreground', labelColumn)}
                title={lane.agent}
              >
                <code>{lane.agent}</code>
              </div>
            )}
            <div className="relative h-7 min-w-0 flex-1" title={laneSummary?.(lane)}>
              {ticks.map((tick) => (
                <div
                  key={tick.fraction}
                  className="absolute inset-y-0 w-px bg-border/50"
                  style={{ left: `${tick.fraction * 100}%` }}
                />
              ))}
              {/* The full window, then the stretch this agent actually
                    reported across. The difference between the two is the part
                    worth seeing: bare track on the right is an agent that has
                    gone quiet. */}
              <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border" />
              <div
                className="absolute top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-muted-foreground/25"
                style={{
                  left: `${lane.from * 100}%`,
                  width: `${Math.max(0, lane.to - lane.from) * 100}%`,
                }}
              />
              {lane.segments.map((segment) => (
                <span
                  key={segment.from}
                  data-mark={segment.outcome}
                  className={cn(
                    'absolute top-1/2 h-1 -translate-y-1/2',
                    OUTCOME[segment.outcome].className,
                  )}
                  style={{
                    left: `${segment.from * 100}%`,
                    width: `${(segment.to - segment.from) * 100}%`,
                  }}
                />
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-1.5 flex gap-3">
        {showLabels && <div className={cn('shrink-0', labelColumn)} />}
        <div className="relative h-4 min-w-0 flex-1">
          {ticks.map((tick, i) => (
            <span
              key={tick.fraction}
              className={cn(
                'absolute text-2xs tabular-nums text-muted-foreground',
                // At 375px the track is ~180px wide once the label column
                // is taken out, and five 40px timestamps in it overlap into
                // an unreadable smear. The ends carry the window, which is
                // what the axis is for; the three interior ticks are
                // resolution, and resolution is what a phone gives up.
                i !== 0 && i !== TICKS - 1 && 'max-sm:hidden',
              )}
              style={
                i === 0
                  ? { left: 0 }
                  : i === TICKS - 1
                    ? { right: 0 }
                    : { left: `${tick.fraction * 100}%`, transform: 'translateX(-50%)' }
              }
            >
              {tick.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
})

// The order the lane's colours are worth learning in, least to most demanding.
const LEGEND: Outcome[] = ['unchanged', 'changed', 'skipped', 'failed']

// Static, so memoised to render once: it would otherwise be rebuilt every time
// the panel around it re-renders for a new converge.
const Legend = memo(function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted-foreground">
      {LEGEND.map((outcome) => (
        <span key={outcome} className="flex items-center gap-1.5">
          {/* The swatch is the word restated in colour, so it is hidden: read
              out, the row became "colour unchanged, colour changed". */}
          <span aria-hidden className={cn('h-1 w-5', OUTCOME[outcome].className)} />
          {OUTCOME[outcome].word}
        </span>
      ))}
      <span className="text-muted-foreground">gaps are stretches with no converge</span>
    </div>
  )
})
