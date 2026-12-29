import { useSyncExternalStore } from 'react'

// One shared clock for everything on the page that renders "time since" -
// DateTooltip's "3m ago" first among them.
//
// Those labels used to refresh only when something above them happened to
// re-render, which on a polled list was every 5-10s and on a quiet page was
// never. That made the label's freshness a side effect of its parent, and it
// made memoising the row impossible: the moment a fleet row skips a render, its
// "just now" is frozen. A shared tick is what lets the row (and DateTooltip
// itself) be memoised while the relative label still moves.
//
// One interval for the whole document rather than one per instance: an agents
// page is thousands of rows, and a timer per row is thousands of timers firing
// out of phase, each its own React update. Here every subscriber is notified in
// the same task, React batches the re-renders into one commit, and the interval
// only exists while something is subscribed - the last unsubscribe clears it,
// so an unmounted page leaves nothing running.
//
// 30s against labels with minute resolution: a label is at most half a minute
// behind the wall clock, which is far tighter than "whenever the parent next
// rendered" was, and costs two cheap passes a minute.
export const TICK_PERIOD = 30_000

let tick = 0
let timer: ReturnType<typeof setInterval> | undefined
const listeners = new Set<() => void>()

function bump() {
  tick += 1
  for (const listener of listeners) listener()
}

// Background tabs have their timers throttled (to once a minute or worse), so a
// tab brought back to the front would show labels up to that much stale until
// the next tick. Bumping on return makes them current the moment anyone can see
// them.
function onVisibilityChange() {
  if (document.visibilityState === 'visible') bump()
}

export function subscribeTick(listener: () => void): () => void {
  listeners.add(listener)
  if (timer === undefined) {
    timer = setInterval(bump, TICK_PERIOD)
    // Guarded because this also runs under node (the static-markup tests and
    // anything else rendering outside a browser), where there is no document.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer)
      timer = undefined
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }
}

export function getTick(): number {
  return tick
}

// Re-renders the caller once per tick. The value is only a counter; read the
// clock (Date.now(), relativeTime) in render as before - this only decides when
// that render happens.
export function useTick(): number {
  return useSyncExternalStore(subscribeTick, getTick, getTick)
}
