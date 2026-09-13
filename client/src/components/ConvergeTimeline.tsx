import { useMemo } from 'react'
import { cn, relativeTime } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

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

type Outcome = 'failed' | 'changed' | 'unchanged'

// A converge is filed under the worst thing that happened in it: a run that
// changed nine resources and failed one is a failure, because that is the one an
// operator has to do something about.
function outcomeOf(mark: ConvergeMark): Outcome {
  if (mark.failed > 0) return 'failed'
  if (mark.changed > 0) return 'changed'
  return 'unchanged'
}

const RANK: Record<Outcome, number> = { unchanged: 0, changed: 1, failed: 2 }

// What one converge did, in the words the agent's own task history uses. A
// converge that touched nothing still reports how much it checked, because "34
// resources, nothing to do" and "no data" are very different things to read off
// a lane that looks identical for both.
function markSummary(mark: ConvergeMark): string {
  const parts: string[] = []
  if (mark.changed > 0) parts.push(`${mark.changed} changed`)
  if (mark.failed > 0) parts.push(`${mark.failed} failed`)
  if (mark.skipped) parts.push(`${mark.skipped} skipped`)
  if (parts.length === 0) return `${mark.unchanged} resources, nothing to do`
  return parts.join(', ')
}

// How many converges a slot's tooltip lists before it stops. A slot on a busy
// week-long window can hold a dozen, and a panel that long stops being a hint
// and starts being a page - the ones it does show are the most recent, which is
// what a reader hovering a stretch is asking about.
const TOOLTIP_MARKS = 6

// Outcome on three channels, not one. The lane used to differ only by hue on a
// 4px bar, which is the canonical deuteranopia failure - green and red at that
// height are the same grey stripe - and neither mitigation present helped: the
// sr-only list is for assistive tech, and a legend can name the colours but
// cannot tell a reader which colour a given segment is. Thickness is a channel
// that survives greyscale and a bad monitor, and it is ordered the way severity
// is: a failure is the thickest thing on the lane, a clean converge the
// thinnest. The legend draws the same three shapes, so the key still reads.
const SEGMENT: Record<Outcome, string> = {
  failed: 'h-2 bg-destructive',
  changed: 'h-1 bg-info',
  unchanged: 'h-0.5 bg-success',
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
//
// It carries the converges of the slot that opened it, not just their verdict:
// the segment is the only thing on screen an operator can point at, so it has to
// be able to answer "which converge was that, and when". Slot.marks and
// Slot.touched were computed for exactly this and then read by nothing, which is
// what left the dashboard's headline instrument showing a red stretch with no
// route to the failure behind it.
interface Segment {
  from: number
  to: number
  outcome: Outcome
  marks: ConvergeMark[]
  touched: number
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
}

function formatTick(ms: number, spanMs: number) {
  const at = new Date(ms)
  // Past a day and a half, clock times repeat and stop identifying a point;
  // switch the axis to dates rather than render four indistinguishable 09:00s.
  if (spanMs >= 36 * 60 * 60 * 1000)
    return at.toLocaleDateString([], { month: 'short', day: 'numeric' })
  return at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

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
      marks: slot.marks,
      touched: slot.touched,
    })
  }

  return segments
}

// Group marks by agent, then collapse each lane's marks into slots.
function toLanes(marks: ConvergeMark[], start: number, span: number): Lane[] {
  const byAgent = new Map<string, ConvergeMark[]>()
  for (const mark of marks) {
    const existing = byAgent.get(mark.agent)
    if (existing) existing.push(mark)
    else byAgent.set(mark.agent, [mark])
  }

  const lanes: Lane[] = []
  for (const [agent, entries] of byAgent) {
    const bySlot = new Map<number, ConvergeMark[]>()
    let from = 1
    let to = 0
    let latest = entries[0].time

    for (const mark of entries) {
      const at = new Date(mark.time).getTime()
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
      if (mark.time > latest) latest = mark.time
    }

    if (bySlot.size === 0) continue

    const slots = [...bySlot.entries()]
      .map(([index, slotMarks]) => ({
        index,
        marks: slotMarks,
        outcome: slotMarks.reduce<Outcome>(
          (worst, mark) => (RANK[outcomeOf(mark)] > RANK[worst] ? outcomeOf(mark) : worst),
          'unchanged',
        ),
        touched: slotMarks.reduce((total, mark) => total + mark.changed + mark.failed, 0),
      }))
      .sort((a, b) => a.index - b.index)

    lanes.push({
      agent,
      slots,
      segments: toSegments(slots),
      hasFailure: slots.some((slot) => slot.outcome === 'failed'),
      from,
      to,
      latest,
      total: entries.length,
    })
  }

  // Failures first, then alphabetically - deliberately not by recency. This is a
  // live view on the dashboard, and ordering by last-seen would make every
  // arriving event reshuffle the rows under the reader's eyes. Alphabetical
  // within each group means a lane only ever moves when its failure state
  // changes, which is a move worth noticing.
  return lanes.sort((a, b) => {
    if (a.hasFailure !== b.hasFailure) return a.hasFailure ? -1 : 1
    return a.agent.localeCompare(b.agent)
  })
}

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
}

export function ConvergeTimeline({
  marks,
  now,
  maxLanes = DEFAULT_MAX_LANES,
  showLaneLabels = true,
  className,
  emptyMessage = 'waiting for converge activity…',
}: ConvergeTimelineProps) {
  const model = useMemo(() => {
    const end = now ?? Date.now()
    const times = marks.map((mark) => new Date(mark.time).getTime()).filter(Number.isFinite)
    const earliest = times.length ? Math.min(...times) : end
    // A fleet that converged twice in the last two minutes would otherwise get a
    // two-minute axis, where a single scheduling jitter reads as a huge gap.
    const start = end - earliest < MIN_SPAN_MS ? end - MIN_SPAN_MS : earliest
    const span = Math.max(end - start, 1)
    const lanes = toLanes(marks, start, span)

    return {
      start,
      span,
      lanes: lanes.slice(0, maxLanes),
      hidden: Math.max(0, lanes.length - maxLanes),
      ticks: Array.from({ length: TICKS }, (_, i) => {
        const fraction = i / (TICKS - 1)
        return { fraction, at: start + span * fraction }
      }),
    }
  }, [marks, now, maxLanes])

  // Nothing to draw yet is still drawn: the instrument renders with bare rails
  // and a live axis, and the message sits over it. A line of centred text was a
  // different component in the same slot - the panel changed shape the moment
  // the first converge landed, and until then it said nothing about what was
  // going to appear there. Empty rails say "lanes, on a time axis" before there
  // is anything in them.
  const empty = model.lanes.length === 0
  const lanes: Lane[] = empty
    ? Array.from({ length: EMPTY_LANES }, (_, i) => ({
        agent: `empty-${i}`,
        slots: [],
        segments: [],
        hasFailure: false,
        from: 0,
        to: 0,
        latest: '',
        total: 0,
      }))
    : model.lanes

  // w-36 rather than w-28: konfig-prod-web-03.eu-west-1 is not an unusual
  // hostname and 7rem clipped it around the fourteenth character. The extra rem
  // does not make every name fit - nothing would - so the label also carries the
  // full name on hover, which is how the rest of the console recovers a
  // truncated id.
  const labelColumn = showLaneLabels ? 'w-36' : 'w-0'

  return (
    <div className={className}>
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
          <p className="pointer-events-none absolute inset-x-0 top-8 z-10 text-center text-ui text-muted-foreground">
            <span className="bg-card px-2">{emptyMessage}</span>
          </p>
        )}
        <div aria-hidden>
          <div className="space-y-1">
            {lanes.map((lane) => (
              <div key={lane.agent} className="flex items-center gap-3">
                {showLaneLabels && (
                  <div
                    className={cn('shrink-0 truncate text-2xs text-muted-foreground', labelColumn)}
                  >
                    {!empty && (
                      // Hover-only, and deliberately not HintTooltip: that
                      // renders a real button, and a tab stop inside this
                      // aria-hidden subtree would be focusable content a screen
                      // reader is told does not exist. The whole chrome is
                      // decoration for assistive tech - the sr-only list below
                      // is where the lanes are actually stated, hostname
                      // included - so what is missing here is a sighted
                      // reader's route to a clipped name, and that is what a
                      // hover gives.
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <code className="cursor-default">{lane.agent}</code>
                        </TooltipTrigger>
                        <TooltipContent>
                          <code>{lane.agent}</code>
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                )}
                <div className="relative h-7 min-w-0 flex-1">
                  {model.ticks.map((tick) => (
                    <div
                      key={tick.fraction}
                      className="absolute inset-y-0 w-px bg-foreground/10"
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
                    // The trigger is the full height of the lane, not the bar:
                    // a segment can be four pixels tall and a fraction of a
                    // percent wide, which is not a hover target. The visible
                    // stripe sits centred inside it, so the hit area is the
                    // 28px row while the drawing is unchanged.
                    <Tooltip key={segment.from}>
                      <TooltipTrigger asChild>
                        <span
                          data-mark={segment.outcome}
                          className="absolute inset-y-0 flex cursor-default items-center"
                          style={{
                            left: `${segment.from * 100}%`,
                            width: `${(segment.to - segment.from) * 100}%`,
                          }}
                        >
                          <span className={cn('w-full', SEGMENT[segment.outcome])} />
                        </span>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-sm">
                        <SegmentDetail agent={lane.agent} segment={segment} />
                      </TooltipContent>
                    </Tooltip>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-1.5 flex gap-3">
            {showLaneLabels && <div className={cn('shrink-0', labelColumn)} />}
            <div className="relative h-4 min-w-0 flex-1">
              {model.ticks.map((tick, i) => (
                <span
                  key={tick.fraction}
                  className="absolute text-2xs tabular-nums text-muted-foreground"
                  style={
                    i === 0
                      ? { left: 0 }
                      : i === TICKS - 1
                        ? { right: 0 }
                        : { left: `${tick.fraction * 100}%`, transform: 'translateX(-50%)' }
                  }
                >
                  {formatTick(tick.at, model.span)}
                </span>
              ))}
            </div>
          </div>
        </div>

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

      {/* The per-segment tooltips above are hover-only by design (see the lane
          label), so this stays the one place the counts are stated in words for
          anyone not reading the colours, and the only statement of the lanes at
          all for a screen reader. Keep it in step with what the lane draws. */}
      <ul className="sr-only">
        {model.lanes.map((lane) => {
          const failed = lane.slots.filter((slot) => slot.outcome === 'failed').length
          const changed = lane.slots.filter((slot) => slot.outcome === 'changed').length

          return (
            <li key={lane.agent}>
              {lane.agent}: {lane.total} converges in the {formatSpan(model.span)}, in {changed}{' '}
              periods that changed something and {failed} that failed. last converge{' '}
              {relativeTime(lane.latest)}.
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// What a slot's converges were, for the hover. The counts are already computed
// on the way to the segment's colour; this is the first thing that reads them.
//
// Exported for the tests: the panel is portalled and only mounted on open, so
// static markup never carries it, and the tests here have no DOM to open a
// tooltip in. Asserting it through the component it renders is the difference
// between pinning what the hover says and pinning that a trigger exists.
export function SegmentDetail({ agent, segment }: { agent: string; segment: Segment }) {
  // Newest first: a reader hovering a stretch is asking what just happened on
  // it, and it is the tail that gets dropped when a dense slot overflows.
  const marks = [...segment.marks].sort((a, b) => b.time.localeCompare(a.time))
  const shown = marks.slice(0, TOOLTIP_MARKS)

  return (
    <div className="space-y-1">
      <div className="flex items-baseline gap-1.5">
        <code>{agent}</code>
        <span className="text-background/70">
          {marks.length} converge{marks.length === 1 ? '' : 's'}
          {segment.touched > 0 && `, ${segment.touched} resources touched`}
        </span>
      </div>
      <ul className="space-y-0.5">
        {shown.map((mark) => (
          <li key={mark.id}>
            {relativeTime(mark.time)} · {markSummary(mark)}
          </li>
        ))}
      </ul>
      {marks.length > shown.length && (
        <p className="text-background/70">
          {marks.length - shown.length} earlier in this slot not listed
        </p>
      )}
    </div>
  )
}

// Each key draws the shape it names, at the thickness the lane uses. A legend of
// three identical swatches in three hues tells a colour-blind reader the names
// of colours they cannot pick out; three different thicknesses are something
// they can match against the chart.
function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted-foreground">
      {(['unchanged', 'changed', 'failed'] as const).map((outcome) => (
        <span key={outcome} className="flex items-center gap-1.5">
          {/* Fixed-height box around the swatch so the three keys sit on one
              baseline rather than stepping up with the thickness. */}
          <span className="flex h-2 w-5 items-center">
            <span className={cn('w-full', SEGMENT[outcome])} />
          </span>
          {outcome}
        </span>
      ))}
      <span className="text-muted-foreground">gaps are stretches with no converge</span>
    </div>
  )
}
