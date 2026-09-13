import { useState } from 'react'
import type { ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Alert, AlertDescription } from '@/components/ui/alert'

// Reusable confirmation for destructive actions (AGENTS.md: always confirm
// destructive actions with a dialog). Header → footer directly, per the
// no-content modal pattern; the confirm button keeps its label and only
// disables while the action runs.
// `open`/`onOpenChange` are optional: pass them when the thing that decides to
// confirm is not a trigger the operator clicked. Promoting a member to owner is
// the case that needed it - the decision arrives as a Select value change, and
// without a controlled mode that flow had to hand-rebuild this dialog inline,
// which is how the console's one confirmation design starts becoming two.
//
// AlertDialog, not Dialog. Every destructive flow in the console routes through
// here - deregister an agent, remove a member, revoke an invitation, regenerate
// a token, disconnect a git source, delete a file - and `role="alertdialog"` is
// what tells a screen reader the dialog demands a response before anything else
// can happen. It also makes the cancel-focus and the action/cancel pairing part
// of the primitive's contract rather than something this component happened to
// get right by DOM order.
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel = 'confirm',
  // Destructive by default, because most of these are. But "converge now", whose
  // own description says it changes no configuration, was rendering a red
  // confirm button - and a red button on a benign action is how operators learn
  // to click through red ones.
  confirmVariant = 'destructive',
  onConfirm,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger?: ReactNode
  title: string
  description: ReactNode
  confirmLabel?: string
  confirmVariant?: 'destructive' | 'default'
  onConfirm: () => unknown | Promise<unknown>
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)

  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen

  function setOpen(next: boolean) {
    // A dialog reopened after a failure starts clean: the previous attempt's
    // error is about a click the operator has already been told about.
    if (next) setError(undefined)
    if (!isControlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  // try/finally with no catch left a rejected onConfirm as an unhandled
  // rejection, and the operator watching the dialog saw the confirm button
  // re-enable itself with no explanation - the action had failed and only the
  // callers that happened to carry their own onError toast said so. This is the
  // console's one confirmation surface, so it reports its own failures.
  async function handleConfirm() {
    try {
      setPending(true)
      setError(undefined)
      await onConfirm()
      setOpen(false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'the action failed')
    } finally {
      setPending(false)
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
      {trigger && <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>}
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription className="text-ui">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          // role="alert" because it appears in response to the click the
          // operator just made, which is the case ui/alert.tsx documents as
          // wanting to be announced.
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel size="sm" disabled={pending}>
            cancel
          </AlertDialogCancel>
          {/* preventDefault because AlertDialogAction closes the dialog on
              click: the confirmation has to stay up until the action resolves,
              and stay up with its error when it does not. */}
          <AlertDialogAction
            variant={confirmVariant}
            size="sm"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault()
              void handleConfirm()
            }}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
