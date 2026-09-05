import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

// Reusable confirmation for destructive actions (AGENTS.md: always confirm
// destructive actions with a dialog). Header → footer directly, per the
// no-content modal pattern; the confirm button keeps its label and only
// disables while the action runs.
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel = 'confirm',
  onConfirm,
}: {
  trigger: ReactNode
  title: string
  description: ReactNode
  confirmLabel?: string
  onConfirm: () => unknown | Promise<unknown>
}) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)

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
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="p-0 sm:max-w-md">
        <DialogHeader className="px-6 pb-4 pt-6 text-left">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="mt-2 text-[13px]">{description}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col-reverse gap-2 border-t border-border bg-muted/30 px-6 py-4 sm:flex-row sm:justify-end">
          <DialogClose asChild>
            <Button variant="outline" size="sm" disabled={pending}>
              cancel
            </Button>
          </DialogClose>
          <Button variant="destructive" size="sm" onClick={handleConfirm} disabled={pending}>
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
