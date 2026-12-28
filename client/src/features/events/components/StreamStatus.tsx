import { Activity, ServerOff } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import type { StreamStatus as Status } from '@/features/events/stream'
import { cn } from '@/lib/utils'

// What the badge says for each state of the connection, and the variant it
// wears. Written as one table rather than a chain of ternaries in the markup
// because the whole point of it is that the five readings are five different
// words: the version this replaces had two flags and three words between them,
// so "the controlplane is down" and "the page has been open for half a second"
// were the same badge.
function reading(status: Status, everOpened: boolean, paused: boolean) {
  switch (status) {
    case 'connecting':
      return { label: 'connecting…', variant: 'secondary' as const }
    // Open, replaying the history the page opens with. A different word from
    // "connecting" because it is a different fact - the controlplane answered -
    // and both render the same skeleton, so the badge is the only place an
    // operator can tell a slow replay from a slow connect.
    case 'replaying':
      return { label: 'catching up', variant: 'secondary' as const }
    // `success`, not the solid `default` this used to wear: the dashboard's
    // stream badges were already green for "live", so the same stream read as
    // a green pill on one page and a solid primary one on the next. Healthy is
    // the outcome family's green everywhere else in the console too.
    case 'live':
      return paused
        ? { label: 'paused', variant: 'secondary' as const }
        : { label: 'live', variant: 'success' as const }
    case 'reconnecting':
      return everOpened
        ? { label: 'stream dropped', variant: 'error' as const }
        : { label: 'not connected', variant: 'error' as const }
  }
}

// The stream's own state, as one badge.
//
// role=status: a stream that drops announces itself, since the rest of the page
// just stops changing and looks like a quiet fleet. It is the connection state
// that is announced and deliberately not the events - an aria-live feed on a
// fleet-wide converge is two hundred announcements an operator cannot
// interrupt, and the thing that actually changed is whether the page is still
// being told anything.
export function StreamBadge({
  status,
  everOpened,
  paused,
}: {
  status: Status
  everOpened: boolean
  paused: boolean
}) {
  const { label, variant } = reading(status, everOpened, paused)
  // Only while rows are actually arriving: a paused tail is open but not
  // moving, and a pulse there would contradict the word beside it.
  const moving = status === 'live' && !paused

  return (
    <Badge role="status" variant={variant} className="gap-1.5">
      {/* The pulse is a second signal for "live", beside the word and the
          colour, and it is decoration - aria-hidden, and motion-safe so a
          reader who asked for reduced motion keeps the word and loses nothing. */}
      <Activity aria-hidden className={cn('size-3', moving && 'motion-safe:animate-pulse')} />
      {label}
    </Badge>
  )
}

// The notice that sits above the table while it is showing rows the stream is
// no longer keeping current.
//
// This is the case the badge alone cannot carry. A dead EventSource over a
// table of events an operator recognises is the most misleading thing this page
// can render: every row is real, the newest one is minutes old, and nothing in
// the table says the feed stopped - so a converge that never arrives reads as a
// converge that never happened.
//
// Not a live region. The badge above already announces the drop, and §2 keeps
// error panels as content the operator navigates to rather than as a second
// announcement of the same fact.
//
// It takes no `everOpened`: rows can only have come from a stream that opened
// at some point, so there is one sentence here rather than a branch that cannot
// be reached.
export function StreamNotice() {
  return (
    <div className="mb-3 flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-ui text-destructive">
      <ServerOff aria-hidden className="mt-0.5 size-4 shrink-0" />
      {/* min-w-0 so the sentence wraps inside the panel rather than widening
          it past the page on a 375px window. */}
      <p className="min-w-0">
        the event stream dropped, so nothing new is arriving: the rows below are the last the
        controlplane delivered, not the fleet as it is now. the console keeps retrying, waiting
        longer after each attempt.
      </p>
    </div>
  )
}
