import { memo } from 'react'
import { Copy } from 'lucide-react'

import { DateTooltip } from '@/components/DateTooltip'
import { PayloadView } from '@/components/PayloadView'
import { labelClass } from '@/components/typography'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { StateReport } from '@/features/agents/components/StateReport'
import { convergeOutcome } from '@/features/agents/converge'
import { describe, text } from '@/features/events/describe'
import type { FleetEvent } from '@/lib/api/types'
import { cn, copyToClipboard } from '@/lib/utils'

// The two dialog panes and the report beside them are one reading surface, so
// their scroll height is one number: three separate `max-h-[28rem]` literals
// could drift apart and leave the two columns of the dialog ending at different
// heights.
const PANE_HEIGHT = 'max-h-112'

// The same two halves a task carries, copied onto the event: the report in
// `result`, the one-line failure in `error` (internal/controlplane/main.go).
// The row above stays led by the failure, which is what a scan of the column is
// looking for; the dialog is where the report has to survive.
//
// A converge report is per-resource text; render it structured, like a task's.
//
// Exported for the layout harness. Nothing else renders it outside the dialog,
// and it is exported anyway because a Radix portal does not render under
// renderToStaticMarkup: mounting EventDialog in the harness produces the page
// with no dialog in it at all, so the two panes that hold this page's most
// unbounded content - a command's whole stdout, an event's whole payload -
// were the one part of the feed that could not be looked at.
export function EventDetail({ event }: { event: FleetEvent }) {
  const data = event.data ?? {}
  const { body, headline } = convergeOutcome(text(data.result), text(data.error))
  const failed = text(data.error) !== '' || text(data.status) === 'failed'
  const isReport = event.category === 'state' || event.category === 'job'

  return (
    <>
      <DialogHeader className="gap-2">
        {/* Wraps rather than pushing the dialog wide: an agent id is a hostname
            and can be longer than the title line on a narrow window. */}
        <DialogTitle className="flex flex-wrap items-center gap-2">
          <code className="text-sm">
            {event.category}.{event.name}
          </code>
          {/* data-verbatim on the badge, not on the title: a dialog title is our
              own chrome and is lowercased for the voice, but a hostname inside
              it is the classic miss - index.css lowercases both
              [data-slot='dialog-title'] and [data-slot='badge'], so `WEB-01`
              was reported as `web-01` on the one surface an operator reads to
              identify a host. */}
          {event.agent_id && (
            <Badge data-verbatim variant="secondary">
              {event.agent_id}
            </Badge>
          )}
        </DialogTitle>
        {/* The copy control sits beside the description rather than inside it:
            Radix points the dialog's aria-describedby at DialogDescription, and
            a button in there would have its name read into the description -
            "<uuid> copy the event id · 3m ago" - every time the dialog opens. */}
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          <DialogDescription className="min-w-0">
            {/* break-words, not the break-all this carried. An event id is a
                uuid: hyphens every four to twelve characters, so there are real
                break opportunities in it and break-all's "split between any two
                characters" would slice a group mid-way with one sitting right
                there (§8 defect 2). In practice neither binds - at the dialog's
                sm:max-w-5xl a 36-character id is one line at every width, and
                the render is identical either way - so this is the latent
                treatment being made the correct one rather than a visible fix. */}
            <code className="text-ui break-words">{event.id}</code> &middot;{' '}
            <DateTooltip date={event.timestamp} />
          </DialogDescription>
          {/* The id is what an operator pastes into a controlplane log search
              or a ticket, and selecting a uuid by hand inside a dialog is the
              fiddliest thing on the page. copyToClipboard toasts on both
              outcomes, and sonner announces, so the confirmation is spoken as
              well as shown - the same control the agent token carries. */}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="copy the event id"
            onClick={() => void copyToClipboard(event.id, 'event id copied')}
          >
            <Copy aria-hidden />
          </Button>
        </div>
      </DialogHeader>

      <div className="mt-2 grid items-start gap-5 md:grid-cols-2 md:gap-8">
        {/* min-w-0 on both columns. A grid child's automatic minimum is its
            content, so a single unbroken line - a base64 blob in a command's
            stdout, a rendered path under a deep prefix - pushed its own track
            wider than the track it was given, and the dialog grew past the
            viewport with the overflow-auto on the pane inside it never getting
            a chance to scroll. */}
        <div className="min-w-0 space-y-2.5">
          {/* h3: the dialog's own title is the h2 above, so the two column
              labels nest under it rather than skipping a level. */}
          <h3 className={labelClass}>{headline ? 'report' : failed ? 'error' : 'result'}</h3>
          {isReport && body ? (
            <StateReport
              text={body}
              headline={headline}
              tone={failed ? 'failed' : 'muted'}
              className={PANE_HEIGHT}
            />
          ) : (
            <pre
              className={cn(
                PANE_HEIGHT,
                // whitespace-pre-wrap and break-words: what lands here is a
                // command's stdout or an error string, and both arrive with
                // lines of no particular length. A plain `pre` scrolls
                // sideways, which is the one direction a reader cannot follow
                // a sentence in - and the overflow-auto is kept for the lines
                // that are structured and must not be re-wrapped blind.
                //
                // break-words, not the break-all this carried. Rendered, that
                // broke at the character the line ran out on and ignored the
                // spaces: `module=platfor/m/observability`, `selector=role
                // =edge,env/ironment=production`, and `journalctl -/n 200`
                // with the space sitting right there. break-words wraps at the
                // spaces the text has and only splits a token that genuinely
                // cannot fit, which is what a shell line and an error sentence
                // both want.
                'overflow-auto rounded-lg border p-4 font-mono text-ui leading-relaxed break-words whitespace-pre-wrap',
                failed
                  ? 'border-destructive/30 bg-destructive/10 text-destructive'
                  : 'border-border bg-muted/40',
              )}
            >
              {body || describe(event)}
            </pre>
          )}
        </div>

        <div className="min-w-0 space-y-2.5">
          <h3 className={labelClass}>payload</h3>
          {/* An event's data carries the whole converge report in one field, so
              the field values are laid out as text rather than as a JSON string
              with its newlines escaped. The raw json is a click away. */}
          <PayloadView payload={event.data} className={PANE_HEIGHT} />
        </div>
      </div>
    </>
  )
}

// The dialog one row opens.
//
// Radix owns the semantics this needs and they are the reason it is a Dialog
// and not a panel: the focus trap, Escape, restoring focus to the row's button
// on close, and the accessible name off DialogTitle. The content is mounted
// only while an event is selected, so the payload of a two-hundred-row tail is
// never in the document more than one at a time.
//
// Memoised. The page re-renders on every flush of a live feed, and an open
// dialog under it is a converge report being re-split and re-laid out several
// times a second while the operator is trying to read it - for an event that
// has not changed. Its props are the selected event and a stable callback.
export const EventDialog = memo(function EventDialog({
  event,
  onClose,
}: {
  event: FleetEvent | null
  onClose: () => void
}) {
  return (
    <Dialog open={!!event} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-5xl">
        {event && <EventDetail event={event} />}
      </DialogContent>
    </Dialog>
  )
})
