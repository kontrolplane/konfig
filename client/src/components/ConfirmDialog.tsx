import { useState } from 'react'
import type { ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

// Reusable confirmation for destructive actions (AGENTS.md: always confirm
// destructive actions with a dialog). Header → footer directly, per the
// no-content modal pattern; the confirm button keeps its label and only
// disables while the action runs.
// `open`/`onOpenChange` are optional: pass them when the thing that decides to
// confirm is not a trigger the operator clicked. Promoting a member to owner is
// the case that needed it - the decision arrives as a Select value change, and
// without a controlled mode that flow had to hand-rebuild this dialog inline,
// which is how the console's one confirmation design starts becoming two.
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel = 'confirm',
  pendingLabel,
  tone = 'destructive',
  onConfirm,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger?: ReactNode
  // Name the thing being destroyed here, not just the verb: "deregister agent"
  // in a fleet of four hundred is not a question an operator can answer.
  title: string
  description: ReactNode
  confirmLabel?: string
  // The in-flight verb, where the wait is perceptible ("deregistering"). The
  // spinner shows regardless; this replaces the label as well, which is what
  // §7 asks for and what a generic component cannot conjugate on its own.
  pendingLabel?: string
  // Defaults to destructive because that is what this dialog is for. `default`
  // exists for the confirmations that are not destructive - re-applying the
  // desired state, say - where a red button is colour claiming a severity the
  // action does not have.
  tone?: 'default' | 'destructive'
  onConfirm: () => unknown | Promise<unknown>
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen

  function setOpen(next: boolean) {
    // A reopened dialog must not still be showing the last attempt's failure:
    // the operator is being asked the question again, not shown an answer.
    if (!next) setError(null)
    if (!isControlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  async function handleConfirm() {
    setError(null)
    setPending(true)
    try {
      await onConfirm()
      setOpen(false)
    } catch (failure) {
      // Stay open and say what happened. The previous version let the rejection
      // escape the handler: the dialog correctly stayed open (setOpen was never
      // reached) but said nothing about why, and the rejection surfaced as an
      // unhandled promise. Call sites that pass `mutateAsync` have their own
      // toast.error, so this is deliberately an inline line rather than a
      // second toast - and it is the only report at all for a caller that does
      // not toast. Kept verbatim: lib/api already replaces 5xx bodies with a
      // generic line, so a message that reaches here is one worth reading.
      setError(failure instanceof Error ? failure.message : 'the action did not complete.')
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent
        // alertdialog for the destructive tone: it is the role WAI-ARIA reserves
        // for a modal that interrupts to ask about something consequential, and
        // screen readers announce it as such - with the description read on
        // open, not just the title - where a plain dialog is any panel at all.
        // The non-destructive tone keeps `dialog`, because claiming urgency for
        // a re-apply is the same overstatement as a red button for it.
        // RowLink's ROW_CONTROLS already lists both roles.
        role={tone === 'destructive' ? 'alertdialog' : 'dialog'}
        className="sm:max-w-md"
        // Escape and the close button still work mid-flight: a modal that locks
        // until a fleet-wide operation answers can hold an operator for the
        // length of a NATS fan-out, and they may need the page behind it. A
        // stray click outside does not, because discarding the only report of a
        // destructive action's outcome should take an explicit gesture.
        onPointerDownOutside={(event) => pending && event.preventDefault()}
        onInteractOutside={(event) => pending && event.preventDefault()}
      >
        <DialogHeader className="text-left">
          {/* data-verbatim: dialog-title is a lowercasing selector, and this
              title is asked to name the entity being destroyed - a hostname or
              a file name lowercased is a different entity. */}
          <DialogTitle data-verbatim>{title}</DialogTitle>
          <DialogDescription className="text-ui">{description}</DialogDescription>
        </DialogHeader>
        {error && (
          // role="alert" rather than a plain paragraph: this appears in response
          // to the operator's own click, after focus has already moved past the
          // header, so nothing would take them to it otherwise. data-verbatim
          // because an api error string is not ours to re-case.
          <p role="alert" data-verbatim className="text-ui break-words text-destructive">
            {error}
          </p>
        )}
        {/* DialogFooter rather than a hand-rolled row: the previous version set
            p-0 on the content and then re-typed the footer's own classes at
            bg-muted/30 and px-6 py-4, which is this primitive with two values
            changed. This is the console's only confirmation dialog, so every
            destructive flow inherited the drift.

            Cancel comes first in the DOM on purpose, and it is load-bearing
            rather than cosmetic: Radix moves focus to the first tabbable node
            inside the content on open, so this ordering is what keeps a dialog
            from opening with "deregister" focused, one stray Enter from a
            deregistration. DialogFooter's flex-col-reverse puts it visually
            after the confirm on a phone and before it on a desktop; neither
            changes the focus order. Do not reorder these two. */}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" size="sm" disabled={pending}>
              cancel
            </Button>
          </DialogClose>
          <Button
            variant={tone === 'destructive' ? 'destructive' : 'default'}
            size="sm"
            onClick={handleConfirm}
            disabled={pending}
            aria-busy={pending}
          >
            {pending && <Loader2 aria-hidden className="animate-spin" />}
            {pending ? (pendingLabel ?? confirmLabel) : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
