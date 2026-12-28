import type { ConvergeMark } from '@/components/ConvergeTimeline'

// The order marks are kept in. A cached collator rather than
// `a.localeCompare(b)`, which is specified to behave as `new
// Intl.Collator().compare` and in practice can build that collator per call;
// same order, without the construction on every comparison.
const byTime = new Intl.Collator().compare

// Admits one mark into the converge panel's window: `marks` is the newest `max`
// marks in time order and `seen` the ids of exactly those marks. Both are
// mutated in place. Answers whether the window changed, so the caller only
// renders when there is something new to draw.
//
// This replaces pushing every mark onto an unbounded array and re-sorting all
// of it on each arrival, only to render the last `max` - a dashboard left open
// on a busy fleet grew without limit and spent longer on every converge than
// the one before, and the dedupe set grew alongside it.
//
// The mark goes in after any with the same time, which is where the stable sort
// this replaces put an appended one, so ties keep arrival order. Frames arrive
// almost entirely in time order, so the search lands at the end and the splice
// is an append. An evicted mark's id leaves `seen` with it: a replay of that
// event (a reconnect replays history) is older than everything held, so it
// lands at the front and is evicted straight back out.
// (The one place this differs from never forgetting an id: a replayed event
// whose time exactly equals the oldest held mark's goes in after it and evicts
// it. The window is still the newest `max` distinct marks, just a different
// one of two equal-time candidates.)
export function admit(
  marks: ConvergeMark[],
  seen: Set<string>,
  mark: ConvergeMark,
  max: number,
): boolean {
  if (seen.has(mark.id)) return false

  let low = 0
  let high = marks.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (byTime(marks[middle].time, mark.time) <= 0) low = middle + 1
    else high = middle
  }
  marks.splice(low, 0, mark)
  seen.add(mark.id)

  if (marks.length > max) {
    const evicted = marks.shift()
    if (evicted) seen.delete(evicted.id)
    // Older than the whole window: nothing on screen changed.
    if (evicted === mark) return false
  }
  return true
}
