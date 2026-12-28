import { Link } from '@tanstack/react-router'
import { Activity, ServerOff } from 'lucide-react'

import { ListBody, ListCard } from '@/components/List'
import { Table, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EventRow } from '@/features/events/components/EventRow'
import { MAX_EVENTS, type FeedReading } from '@/features/events/stream'
import type { FleetEvent } from '@/lib/api/types'

// time, event, status, agent, detail, and the chevron that says the row opens
// something.
const COLUMNS = 6

// The feed's table, and the four ways it can have no rows.
//
// Which of them is showing is decided by `feedReading` and handed in, rather
// than re-derived here out of the flags: the whole failure this page had was
// three of those readings collapsing into the fourth, and a table that works
// them out for itself is a table that can be given two at once.
//
// Deliberately not memoised itself. Its rows are, so a render here with
// nothing new costs two hundred cheap comparisons, and that render carries the
// clock below. The visible "3m ago" keeps itself current (DateTooltip takes its
// refreshes from the shared tick in components/ui/tick.ts); the clock here is
// what moves the rest of a row that reads the time, such as the open button's
// accessible name, when the minute it names has ticked over.
export function EventsTable({
  rows,
  reading,
  label,
  noAgents,
  held,
  dropped,
  filtered,
  onSelect,
}: {
  // The events to render, after filtering.
  rows: FleetEvent[]
  reading: FeedReading
  // The plural noun the loading announcement and the no-matches sentence name.
  label: string
  // Whether the organisation has no agents at all, which is the one case where
  // an empty feed has a cause the page can name.
  noAgents: boolean
  // How many events the tail is holding, before filtering.
  held: number
  // How many have fallen out of the tail since the page opened.
  dropped: number
  filtered: boolean
  onSelect: (event: FleetEvent) => void
}) {
  // A stream that dropped is not a quiet fleet. The wording sends an operator
  // to the controlplane rather than to their konfig.hcl, and says plainly that
  // the retrying is the console's own and still going.
  const empty =
    reading === 'dropped'
      ? {
          icon: ServerOff,
          title: 'the event stream dropped',
          hint: 'the connection to the controlplane stopped, and nothing can be tailed until it answers. the console keeps retrying, waiting longer after each attempt, and the tail resumes on its own once it comes back.',
        }
      : {
          icon: noAgents ? ServerOff : Activity,
          title: noAgents ? 'no agents in this organisation' : 'waiting for events',
          hint: noAgents ? (
            <>
              every event here comes from an agent. an agent joins this organisation by enrolling
              with its{' '}
              <Link
                to="/access/organisation"
                className="underline underline-offset-4 hover:text-foreground"
              >
                agent token
              </Link>
              ; one enrolled elsewhere reports to that organisation instead.
            </>
          ) : (
            // <code> rather than the backticks this string carried, which
            // rendered as literal backtick characters on the page.
            <>
              agent lifecycle, job returns, state results, and beacons appear here as they happen. a
              converge or a <code>konfig run</code> fills this immediately.
            </>
          ),
        }

  // What the operator is not being shown, said rather than left silent.
  //
  // Both of these are about the tail being a tail. It holds the most recent two
  // hundred events and nothing else, so a busy fleet overruns it in seconds and
  // the filters below narrow what it holds - not the fleet's history. Without
  // the first line a feed that has quietly discarded four hundred events looks
  // complete; without the second, "no beacon events" reads as a fleet with no
  // beacons rather than as a two-hundred-event window with none in it.
  // The clock each row's memo compares against, so a row repaints when its
  // relative time would read differently and not otherwise (see EventRow).
  const now = Date.now()

  const notes: string[] = []
  if (dropped > 0) {
    notes.push(
      `this view tails the most recent ${MAX_EVENTS} events; ${dropped.toLocaleString()} older ${dropped === 1 ? 'event has' : 'events have'} fallen out of it since the page opened.`,
    )
  }
  if (filtered) {
    notes.push(
      `the filters narrow the ${held.toLocaleString()} events held in this view, not the whole of the fleet's history.`,
    )
  }

  return (
    <ListCard>
      <Table stickyHeader regionLabel="event stream">
        <TableHeader>
          <TableRow className="border-b border-border hover:bg-transparent">
            <TableHead className="w-28">time</TableHead>
            <TableHead className="w-56">event</TableHead>
            {/* Its own column rather than a second chip inside `event`, which
                is where it used to live. Two chips in one capped cell made that
                cell's min-content the sum of both, and on a feed the status is
                the thing an operator scans a column *down* - a failed converge
                among two hundred rows - which a chip wrapping under another
                chip cannot be read as. Narrow: the words are `completed`,
                `succeeded`, `running`, `failed`, and a free-form wire string
                only for a status this console has not been taught. */}
            <TableHead className="w-40">status</TableHead>
            <TableHead>agent</TableHead>
            <TableHead>detail</TableHead>
            {/* The chevron column is an affordance, not data, so it stays out
                of the header row a screen reader announces. */}
            <TableHead aria-hidden className="w-10" />
          </TableRow>
        </TableHeader>
        {/* ListBody owns the order of the branches, the aria-busy on the body
            being swapped and the one announcement the skeleton makes. What is
            mapped onto its two flags is the reading: `loading` is the page's
            pending state (connecting, or replaying the history it opens with),
            and `unreachable` is its error state - a controlplane that has never
            answered, which is the one failure that must not render as an empty
            fleet. The other three readings have no rows either, and each is a
            different sentence below. */}
        <ListBody
          state={{ isPending: reading === 'loading', isError: reading === 'unreachable' }}
          rows={reading === 'events' ? rows.length : 0}
          filtered={reading === 'no-matches'}
          colSpan={COLUMNS}
          subject="events"
          label={label}
          empty={empty}
        >
          {rows.map((event) => (
            <EventRow key={event.id} event={event} onSelect={onSelect} now={now} />
          ))}
        </ListBody>
      </Table>
      {notes.length > 0 && (
        <div className="space-y-1 border-t border-border px-4 py-2.5 text-ui text-muted-foreground">
          {notes.map((note) => (
            // whitespace-normal is the table's problem, not this footer's - it
            // sits outside the table, where a sentence wraps by default.
            <p key={note} className="tabular-nums">
              {note}
            </p>
          ))}
        </div>
      )}
    </ListCard>
  )
}
