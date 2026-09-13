// How long something took, as a span rather than as two timestamps.
//
// A run's meta strip used to read "started 3h ago · updated 3h ago" and leave
// the operator to subtract one relative time from another to learn that it ran
// for four minutes - the single number they came to the page for. `relativeTime`
// in lib/utils answers "when", and nothing anywhere answered "how long".
//
// Two units at most, largest first, and the smaller one dropped when it is
// zero: "4m 12s", "1h 3m", "310ms". A fan-out that finishes in 130ms across a
// thousand agents is a real and good outcome, so sub-second spans keep their
// milliseconds instead of rounding to a flat "0s" that reads as a broken clock.
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return `${Math.round(ms)}ms`

  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (days > 0) return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`
  if (hours > 0) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`
  if (minutes > 0) return seconds % 60 === 0 ? `${minutes}m` : `${minutes}m ${seconds % 60}s`
  return `${seconds}s`
}

// The span between two ISO timestamps, as the same string. Returns undefined
// rather than a placeholder when either end is unreadable, so a caller can drop
// the fact entirely instead of printing a dash where a duration belongs.
export function durationBetween(from: string, to: string): string | undefined {
  const start = new Date(from).getTime()
  const end = new Date(to).getTime()
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return undefined
  return formatDuration(end - start)
}
