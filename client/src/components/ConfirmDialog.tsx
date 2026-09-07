import { useState } from 'react'
import type { ReactNode } from 'react'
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
  onConfirm,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger?: ReactNode
  title: string
  description: ReactNode
  confirmLabel?: string
  onConfirm: () => unknown | Promise<unknown>
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [pending, setPending] = useState(false)

  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen

  function setOpen(next: boolean) {
    if (!isControlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  async function handleConfirm() {
    try {
      setPending(true)
      await onConfirm()
      setOpen(false)
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="text-ui">{description}</DialogDescription>
        </DialogHeader>
        {/* DialogFooter rather than a hand-rolled row: the previous version set
            p-0 on the content and then re-typed the footer's own classes at
            bg-muted/30 and px-6 py-4, which is this primitive with two values
            changed. This is the console's only confirmation dialog, so every
            destructive flow inherited the drift. */}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" size="sm" disabled={pending}>
              cancel
            </Button>
          </DialogClose>
          <Button variant="destructive" size="sm" onClick={handleConfirm} disabled={pending}>
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
