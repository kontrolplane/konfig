import { nextRun, timeUntil } from '@/features/schedules/cron'
import { HintTooltip } from '@/components/HintTooltip'

// When this schedule fires next, and which clock that is on.
//
// Two gaps closed at once. Every schedule surface answered "when did it last
// fire" and none of them answered "when does it fire next", which is the
// question an operator opens a timetable to ask - "last run 9h ago" on a
// `0 3 * * *` schedule made them do cron arithmetic in their head to learn it is
// fifteen hours away. And every time on those pages was unlabelled while two
// different clocks were mixed on one screen: the cron is matched in the
// controlplane's own local time (internal/controlplane/schedule.go) and the
// timestamps render in the browser's, with the only mention of that buried
// mid-sentence in one flow panel.
//
// The console cannot resolve the second one properly yet: GET /version reports
// no timezone, so there is nothing to name the controlplane's zone with. Until
// it does, the walk runs on the reader's clock and every printing of it says so
// rather than quietly presenting a number that is out by the offset between the
// two. Gesturing at the ambiguity beats hiding it on a page about work that
// happens with nobody watching.
const CAVEAT =
  'the controlplane matches this cron in its own local time, which it does not report, so this is the next match on your clock - out by whatever the two zones differ by'

// The qualifier that goes after a cron reading printed on its own ("every day at
// 03:00 controlplane time"), so the sentence names the clock it is about. Muted,
// because it is the unit on the value rather than part of the reading.
export function ControlplaneTime() {
  return <span className="text-muted-foreground"> controlplane time</span>
}

// Beyond a week "sat 03:00" stops locating anything, so the date takes over from
// the weekday.
const WEEK = 7 * 24 * 60 * 60 * 1000

function clock(at: Date, from: Date): string {
  return at.getTime() - from.getTime() < WEEK
    ? at.toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : at.toLocaleString(undefined, {
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
}

// The same shape DateTooltip prints for a past instant, zone name included, so
// the two halves of "last run / next run" are one format.
//
// Component options rather than dateStyle/timeStyle: Intl rejects the two
// families together and throws `TypeError: Invalid option` at render, which
// would take out every row that shows a next run.
function absolute(at: Date): string {
  return at.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

export function NextRun({
  cron,
  // For a cell inside a row link: without it the tooltip's button swallows the
  // click that opens the row (see HintTooltip).
  passthrough = false,
}: {
  cron: string
  passthrough?: boolean
}) {
  const now = new Date()
  const next = nextRun(cron, now)

  // An expression the controlplane would reject, or a valid one that never
  // comes round (`0 0 30 2 *`, the 30th of february). The first is already said
  // plainly beside this as the invalid-expression warning, so neither earns a
  // second sentence here: it is the same dash every other no-value cell in the
  // console uses.
  if (!next) return <span className="text-muted-foreground/50">&mdash;</span>

  return (
    <HintTooltip
      hint={
        <>
          {/* data-verbatim because index.css lowercases tooltip content and a
              rendered instant is the Intl formatter's data, not console voice
              (the same reason DateTooltip marks its own). */}
          <span data-verbatim>{absolute(next)}</span>: {CAVEAT}
        </>
      }
      underline={false}
      passthrough={passthrough}
      className="min-w-0"
    >
      <span className="tabular-nums">{timeUntil(next, now)}</span>
      <span data-verbatim className="text-muted-foreground">
        {' · '}
        {clock(next, now)}
      </span>
    </HintTooltip>
  )
}
