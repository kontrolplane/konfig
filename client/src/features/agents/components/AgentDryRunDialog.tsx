import { lazy, Suspense, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Eye, FlaskConical, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

// The report body, loaded on demand. This trigger sits in the header of every
// agent page, so whatever it imports statically is in the chunk every agent
// tab waits on - and the report pulls in TestReport and StateReport's whole
// line parser for a dialog most visits never open. The overview, packages and
// settings tabs had no other use for either.
//
// The import is started when the operator reaches for the button (hover, focus)
// and again in `begin`, so it races the dispatch's own round trip rather than
// following it: by the time there is a task to poll the chunk is normally in
// hand and the fallback below never shows. A failed preload is swallowed for
// the reason features/dashboard/components/Breakdown.tsx gives - lazy() makes
// its own import() on render, which resolves from the module map when the
// preload worked and is a fresh attempt when it did not.
const loadReport = () => import('./AgentDryRunReport')
const preloadReport = () => void loadReport().catch(() => {})
const AgentDryRunReport = lazy(() =>
  loadReport().then((module) => ({ default: module.AgentDryRunReport })),
)

// The banner that says what this dialog is, in the one wording it must never be
// read against.
//
// A dry run's report is byte-identical in shape to a real converge's - same
// summary header, same per-resource lines, same diffs - and the only thing
// separating "your host now looks like this" from "your host would look like
// this" is the verdict wording inside it, which is the agent's to write and not
// this console's to guarantee. An operator who opens this dialog, scrolls, and
// closes it has read a page of changes; the claim that none of them happened has
// to be present on the surface, not inferred from the tense of a verb halfway
// down a scroll box.
//
// So it sits above the report rather than only in the description: the
// description is a line of muted text under a title, which is where the eye
// goes last. The `info` token rather than `success`/`warning` - a plan is
// neither good news nor a problem, and `info` is the console's in-flight /
// informational hue. Tinted at /10 with the token as the foreground, which is
// the badge pattern §3 sets out; both halves resolve in either theme.
//
// Exported so the guarantee is testable on its own. The dialog body is inside a
// Radix portal, and there is no DOM in this test run, so a test that renders
// AgentDryRunDialog sees the trigger button and nothing else - the notice would
// have had no assertion anywhere.
export function DryRunNotice() {
  return (
    <p className="flex items-start gap-2 rounded-lg border border-info/20 bg-info/10 px-3 py-2 text-ui text-info">
      <Eye aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span>
        this is a preview. nothing below has been applied to this host, and nothing will be until a
        converge runs.
      </span>
    </p>
  )
}

// A "dry run" button for an agent: dispatches a test of the agent's current
// effective desired state, then polls the returned task and shows its per-
// resource report (would change / unchanged / …) in a dialog.
//
// Radix owns the dialog's accessibility and it is worth naming what that buys,
// because none of it is hand-rolled here: focus moves into the content on open
// and back to the trigger on close (made explicit below, because the trigger is
// a plain button that disables itself), focus is trapped while it is open, Escape
// and the close button both dismiss, and DialogTitle is the accessible name via
// aria-labelledby. There is no confirm action in here to be default-focused -
// the dispatch already happened, this dialog only reads.
export function AgentDryRunDialog({ agentId }: { agentId: string }) {
  const [open, setOpen] = useState(false)
  const [taskId, setTaskId] = useState<string | undefined>()
  // Where focus goes back to on close, named explicitly. Radix returns focus to
  // whatever held it before the dialog opened, which was this button - but the
  // button disables itself while the dispatch is on the wire, a disabled
  // element drops focus, and Radix's restore then landed on <body>: Escape
  // threw a keyboard user back to the top of the page, a tab stop away from the
  // skip link rather than one from where they were.
  const trigger = useRef<HTMLButtonElement>(null)

  // useMutation rather than a hand-rolled `starting` boolean and a try/catch.
  // It is what the sibling fleet-wide dialog uses
  // (features/profiles/components/ProfileDryRunDialog.tsx), it carries the
  // in-flight and failed states this component was tracking by hand, and - the
  // part that was actually broken - it keeps the failure after the handler
  // returns, so the dialog can render it instead of the error living only in a
  // toast that has already timed out.
  const start = useMutation({
    mutationFn: () => api.agents.test(agentId),
    onSuccess: (dispatched) => setTaskId(dispatched.id),
    // The message off the ApiError verbatim: lib/api already replaces 5xx bodies
    // with a generic line, so a 4xx sentence that reaches here is the
    // controlplane's own and is worth reading.
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not start the dry run'),
  })

  function begin() {
    // A second click while the dispatch is on the wire would run a second dry
    // run and leave the dialog polling whichever task id landed last. The button
    // is already disabled, so this is the belt to that brace - a held Enter on a
    // focused button repeats, and the repeat arrives before React has re-rendered
    // the disabled attribute.
    if (start.isPending) return
    // Cleared before the new dispatch: without this the dialog opens showing the
    // previous run's report while the new one is still being sent, which is the
    // one thing a preview must not do - present an old answer as this one.
    setTaskId(undefined)
    preloadReport()
    setOpen(true)
    start.mutate()
  }

  return (
    <>
      <Button
        ref={trigger}
        variant="outline"
        size="sm"
        onClick={begin}
        onPointerEnter={preloadReport}
        onFocus={preloadReport}
        disabled={start.isPending}
        aria-busy={start.isPending}
      >
        <FlaskConical aria-hidden />
        {start.isPending ? 'starting dry run…' : 'dry run'}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        {/* As wide as the task-detail dialog: a dry run's report carries a
            unified diff per changed file, which a small dialog cannot show. */}
        <DialogContent
          className="sm:max-w-5xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            trigger.current?.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>dry run</DialogTitle>
            <DialogDescription>
              previews what would change if this agent's desired state were applied now. nothing is
              modified.
            </DialogDescription>
          </DialogHeader>

          {start.isError ? (
            // The dialog stays open on a failed dispatch. It used to close
            // itself and leave a toast as the only record, so the operator who
            // was reading the dialog when it vanished had to infer from an
            // absence what had happened; and a toast that has timed out is a
            // report nobody can go back to.
            //
            // role="alert" because this appears in response to the operator's
            // own click, after focus has already moved into the dialog - nothing
            // else would take them to it. The message itself is data-verbatim:
            // an api error string is not ours to re-case, and it is the only
            // part of this panel that says what actually went wrong.
            //
            // The retry sits under the message rather than back on the header
            // button, which is behind this dialog's overlay: the operator who
            // just read why it failed is the one who wants it sent again, and
            // `begin` clears the failure and the old task id before it does.
            <div className="space-y-3 py-6">
              <p role="alert" className="text-sm text-destructive">
                the dry run could not be started, so nothing ran on this host.{' '}
                <span data-verbatim className="break-words text-muted-foreground">
                  {start.error instanceof Error ? start.error.message : 'the request failed.'}
                </span>
              </p>
              <Button variant="outline" size="sm" onClick={begin}>
                <RefreshCw aria-hidden />
                try again
              </Button>
            </div>
          ) : (
            <>
              <DryRunNotice />
              {/* The fallback is TestReport's own in-flight line, word for
                  word and box for box, so a chunk still on the wire reads as
                  the dry run it is waiting on and the report lands in the
                  same place without moving the dialog. */}
              <Suspense
                fallback={
                  <div
                    role="status"
                    className="flex items-center gap-2 py-6 text-sm text-muted-foreground"
                  >
                    <Loader2
                      aria-hidden
                      className="size-4 animate-spin motion-reduce:animate-none"
                    />
                    running dry run…
                  </div>
                }
              >
                <AgentDryRunReport taskId={taskId} starting={start.isPending} />
              </Suspense>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
