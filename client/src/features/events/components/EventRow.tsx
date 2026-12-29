import { memo, type MouseEvent } from 'react'

import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { ROW_CONTROLS, RowChevron, RowFill } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { TableCell, TableRow } from '@/components/ui/table'
import { describe, outcome } from '@/features/events/describe'
import { sameRow, type EventRowProps } from '@/features/events/components/row-memo'
import { relativeTime } from '@/lib/utils'

// How many characters of status fit on one line before the pill is cut.
// Thirteen is what the `w-32` inner box holds; every status this console has a
// reading for is nine or fewer, so the hint is reserved for the free-form ones
// off the wire. Widened from ten once the truncation worked: at ten the
// unrecognised case read `needs_re…`, which is not enough of a status to
// recognise, and the extra 29px costs the detail column little.
const STATUS_INLINE = 13

// One row of the feed, and the dialog it opens.
//
// The event cell holds the real control, the same split RowLink makes in
// components/List.tsx: the keyboard and screen-reader path is that button, and
// the row click stays a mouse convenience. A click that landed on a control of
// its own is left to it rather than opening the dialog twice.
//
// Memoised on `sameRow` (row-memo.ts): a row repaints when its event changes or
// its relative time would read differently, not on every flush of the feed.
export const EventRow = memo(function EventRow({ event, onSelect }: EventRowProps) {
  const result = outcome(event)
  // Once, not twice. The cell and its tooltip render the same sentence, and for
  // a converge report that sentence is a scan of the whole report body.
  const detail = describe(event)

  function openEvent(clicked: MouseEvent<HTMLTableRowElement>) {
    if (clicked.target instanceof HTMLElement) {
      // ROW_CONTROLS rather than the `a,button` this row used to close over.
      // That was the four-selector list RowLink started as, and List.tsx has
      // since grown it to cover the controls a cell can hold that are not
      // buttons - a select's options, a portalled menu item, the panel of a
      // dialog opened from a row. It is exported so this row and RowLink cannot
      // drift into two different answers to "was that click mine".
      const control = clicked.target.closest(ROW_CONTROLS)
      // Mirrors RowLink's guard, including its exemption: a hint trigger marked
      // passthrough wraps the row's own content rather than being a control of
      // its own, so the detail column keeps both its tooltip and its click.
      if (control && !control.hasAttribute('data-hint-passthrough')) return
    }
    onSelect(event)
  }

  return (
    <TableRow className="group cursor-pointer" onClick={openEvent}>
      <TableCell className="py-2.5 tabular-nums text-muted-foreground">
        <DateTooltip date={event.timestamp} />
      </TableCell>
      <TableCell className="min-w-56 py-2.5">
        {/* Capped and wrapping, which is the whole width budget of this row.
            Both chips carry somebody else's words and both were `pill`
            (nowrap, w-fit, max-content), so an unrecognised event type beside a
            free-form status - `compliance.cve_scan_completed` and
            `needs_review_by_platform_engineering` - set this column's
            min-content to ~550px. Rendered at 1024 that left the detail column,
            which is the point of the row, about 230px of a 1230px table: every
            sentence in it cut after twenty characters. `max-w-56` caps what this
            cell can contribute (a box's min-content contribution is clamped by
            its own max-width, which is what a `max-w` on the `td` would not have
            done), `flex-wrap` lets the second chip drop under the first rather
            than widen the row, and shape="block" is §3's geometry for a chip
            holding data: wrap on a real break opportunity, start-aligned, and
            grow rather than clip.

            `className="block"` is not decoration and is the part to leave
            alone. The Badge base is `inline-flex`, so its text is an anonymous
            flex item with `min-width: auto` - a floor of its own min-content -
            and the `break-words` in shape="block" then has nothing to act on:
            at 4x the chip's rounded edge sat mid-word with `ering` and `res`
            painted outside it on the cell background. As a block box the text
            is in a normal flow at the capped width and breaks inside the pill,
            which is what the render now shows.

            min-w-56 on the cell is the floor the cap was missing, and without
            it the cap was the only half in place. RowFill puts `width: 100%`
            on the detail cell, and CSS auto table layout answers that by
            handing every other column its **min-content** - so a column whose
            content is allowed to wrap gets the width of its smallest piece,
            and these chips are block boxes with break-words, whose min-content
            WebKit puts at about one word-fragment. A typical fleet render
            showed it at plain desktop width, not 560: `agent.registered` came
            out as `ag`/`en`/`t.`/`re`/`gi`/`st`/`er`/`ed`, two characters a
            line, in rows 250px tall beside a detail column with 500px to spare
            (§8 defects 2, 3, 4, 5). Same rem as the cap deliberately: floor
            and cap equal makes this a fixed 14rem column, which is what the
            cap's own reasoning already decided this cell was worth, and it is
            the width at which `agent.registered` is one line. The truncating
            columns beside it were never affected, because `truncate` implies
            `white-space: nowrap` and a nowrap box's min-content is its whole
            text - which is why only the two wrapping cells on this page
            collapsed. */}
        <div className="max-w-56">
          {/* data-verbatim: a category and a name are the controlplane's words,
              not ours, and index.css lowercases every [data-slot='badge']. They
              arrive lowercase today, which is exactly what made this safe to
              miss - the first event type that arrives as `agent.CVE_scan` would
              be reported under a name nothing emitted. */}
          <Badge asChild variant="secondary" shape="block" className="block">
            <button
              type="button"
              data-verbatim
              onClick={() => onSelect(event)}
              aria-label={`open the ${event.category}.${event.name} event from ${relativeTime(event.timestamp)}`}
            >
              {event.category}.{event.name}
            </button>
          </Badge>
        </div>
      </TableCell>
      {/* Status, in a column of its own.
          Fixed at `w-32`, and not wrapping. The words are `completed`,
          `succeeded`, `running` and `failed` - nine characters at the widest -
          and `w-32` leaves ~72px of text inside the cell's px-4 and the pill's
          px-2, which is about ten mono characters. So the common case is one
          line by construction and this column never changes a row's height.
          Deliberately NOT `shape="block"`, which is where this started: that
          shape carries `wrap-anywhere` so a cap can bind on a `w-fit` badge,
          and `anywhere` puts min-content at one character. In a narrow column
          that rendered `completed` as `complet`/`ed`, and a free-form status
          this console has not been taught - `needs_review_by_platform_engineering`
          - as a six-line ladder ~130px tall, which is the whole defect this
          column was meant to avoid. `_` is not a break opportunity in any case,
          so no wrap mode renders that string well in 72px.
          A long status therefore truncates and the hint is its recourse, which
          is exactly what the agent column beside it does with a long hostname,
          and the dialog holds the full event either way. The hint is added only
          when the label is long enough to be cut: it is a real button, so
          putting one on every `completed` would add a tab stop per row to a page
          that already has one for the detail cell. */}
      <TableCell className="w-40 py-2.5">
        {/* The cap goes on this div, and it is what makes the truncation
            actually happen. `w-32` on the `th` does not bind: RowFill's
            `width: 100%` on the detail cell makes auto table layout hand every
            other column its *min-content*, and a `block truncate` badge is
            nowrap, so its min-content is the whole 36-character string. The
            column therefore grew to ~340px and starved the detail cell - the
            point of the row - down to ~200px, with every sentence in it cut
            after twenty characters. A box's min-content contribution is clamped
            by its own max-width - except that WebKit does not apply a
            descendant's max-width when it computes a table column's intrinsic
            contribution, which I established by rendering it: with `max-w-24`
            here the column still grew to ~340px and the pill painted over the
            agent cell beside it.
            A *definite* width is the lever that works. `w-24` is 86.4px, which
            plus the cell's px-4 is exactly the `w-32` this column is declared
            as, and comfortably more than the ~77px `completed` needs inside its
            pill - so the column is now deterministic rather than negotiated,
            and `truncate` on the long branch has a real width to ellipsise
            against. */}
        <div className="w-32">
          {result ? (
            /* `block truncate` on the badge, not just a cap: Badge's base is
             `inline-flex`, and `text-overflow: ellipsis` does not apply to a
             flex container - its text is an anonymous flex item. As a block box
             the pill's own `overflow-hidden` and this `truncate` give a real
             ellipsis rather than a hard cut, which is the difference between
             reading `needs_review…` as the start of something and reading it as
             all the controlplane said. */
            result.label.length > STATUS_INLINE ? (
              <HintTooltip
                hint={result.label}
                underline={false}
                passthrough
                className="block w-full"
              >
                {/* `w-full` on BOTH the trigger and the pill, and the trigger is
                    the one that was missing.
                    HintTooltip renders a real `<button>`, and a button
                    shrink-to-fits even at `display: block` - form controls size
                    to their content rather than filling their parent, which is
                    not how a div behaves. So the button sized itself to the
                    36-character status, ~330px, and the pill's `w-full` was
                    100% *of that*: it painted straight over the agent column
                    beside it. I chased this through `max-w-full`, an inner
                    `max-w-24` and then a definite `w-24` before isolating the
                    button in a probe outside the table, which is where it
                    became obvious - the constrained box was correct all along
                    and the button was ignoring it.
                    With the trigger at `w-full` it fills the `w-24` box, the
                    pill fills the trigger, and `truncate` finally has a width
                    to ellipsise against. Only this branch needs any of it: a
                    short status keeps the default `w-fit` below and hugs its
                    own text, which is what a pill should do. */}
                <Badge
                  data-verbatim
                  variant={result.variant}
                  className="block w-full truncate text-left"
                >
                  {result.label}
                </Badge>
              </HintTooltip>
            ) : (
              <Badge data-verbatim variant={result.variant}>
                {result.label}
              </Badge>
            )
          ) : (
            <>
              {/* Most events have no outcome at all - an agent coming online, a
                beacon firing - so this is the common case, not the edge. The
                dash is decoration and the fact is what a screen reader needs:
                "—" read out in a column of statuses is not it. */}
              <span aria-hidden className="text-muted-foreground/40">
                —
              </span>
              <span className="sr-only">this event reports no outcome</span>
            </>
          )}
        </div>
      </TableCell>

      <TableCell className="max-w-48 py-2.5 font-medium">
        {/* The controlplane's own events carry no agent, and an agent
            id is a hostname, so the cell both caps and truncates. */}
        <div className="truncate">
          {/* Truthiness, not `??`: an event the controlplane emitted for
              itself carries `agent_id: ""` as often as it omits the field, and
              a nullish check renders the empty string as an empty cell - which
              in a column of hostnames reads as an agent whose name the console
              lost rather than as an event that has no agent. */}
          {event.agent_id ? (
            // The hint is the recourse this column had none of. At max-w-48 the
            // render cut `web-edge-07.eu-central-1.prod.internal` to
            // `web-edge-07.eu-cent…`, which is the same twenty characters as
            // every other host in that zone - so the column that says which
            // machine this happened on could not distinguish two of them, and
            // the only full copy was behind the dialog. Wrapping it instead was
            // the rejected alternative: it puts every row of a fleet with long
            // hostnames on two lines, on the one page that is watched live.
            <HintTooltip
              hint={event.agent_id}
              underline={false}
              passthrough
              className="block max-w-full truncate font-medium"
            >
              {event.agent_id}
            </HintTooltip>
          ) : (
            <>
              {/* The dash is a placeholder, so it is decoration; what a screen
                  reader needs is the fact, and "—" read out in a column of
                  hostnames is not it. */}
              <span aria-hidden className="text-muted-foreground/40">
                —
              </span>
              <span className="sr-only">no agent; emitted by the controlplane</span>
            </>
          )}
        </div>
      </TableCell>
      {/* RowFill takes the table's spare width and truncates inside
          itself, the same as every other list: a converge summary or
          a rendered path is longer than the column, and a td cannot
          ellipsise its own text.

          The reveal goes through HintTooltip in `passthrough` mode:
          the trigger is a real button, so it carries a role and
          honours the tooltips preference, but it is exempt from the
          row's click guard - otherwise the widest column of the row
          would be the one place that stops opening the dialog. */}
      <RowFill className="font-mono text-ui text-muted-foreground">
        {/* Wider than the default hint panel, and mono like the cell
            it reveals. What lands here is a converge summary line or
            a rendered path - eighty-odd characters of structured
            text, not a phrase - and at the default max-w-xs it came
            out as a narrow column five lines tall.

            `block max-w-full truncate` goes on the trigger itself and not only
            on RowFill's div around it. A button is an inline-block and
            `text-overflow: ellipsis` does not apply to one, so the div clipped
            the sentence at its own edge with no ellipsis at all: `3 changed, 0
            failed, 0 skipped, 31 unchanged` rendered as `3 changed, 0 fail`,
            which reads as the whole of what the controlplane said rather than
            as the start of it. Same pattern as the values page's selector cell,
            the other RowFill in the console holding a hint. */}
        <HintTooltip
          hint={detail}
          contentClassName="max-w-lg font-mono"
          underline={false}
          passthrough
          className="block max-w-full truncate font-mono"
        >
          {detail}
        </HintTooltip>
      </RowFill>
      {/* The same trailing affordance the navigating lists carry:
          without it nothing said the row opened anything. */}
      <RowChevron />
    </TableRow>
  )
}, sameRow)
