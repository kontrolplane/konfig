import { useCallback, useEffect, useRef, useState } from 'react'
import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'
import { toast } from 'sonner'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// Compact relative time ("3h ago"); pair with the full timestamp (see
// DateTooltip) for timezone clarity.
export function relativeTime(iso: string) {
  const diff = Date.now() - new Date(iso).getTime()
  const min = Math.round(diff / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const hr = Math.round(min / 60)
  if (hr < 24) return `${hr}h ago`
  const d = Math.round(hr / 24)
  if (d < 30) return `${d}d ago`
  const mo = Math.round(d / 30)
  if (mo < 12) return `${mo}mo ago`
  return `${Math.round(mo / 12)}y ago`
}

// Copy text to the clipboard and toast the outcome. Shared by the cluster
// detail copy actions (id, name, link, kubeconfig).
//
// Returns whether the write actually landed, which is what a caller drawing its
// own "copied" state needs: the API rejects on an insecure origin and on a
// denied permission, and a button that flips to a tick regardless has told the
// operator their token is on the clipboard when it is not.
export async function copyToClipboard(text: string, message = 'copied'): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    toast.success(message)
    return true
  } catch {
    toast.error('could not copy to clipboard')
    return false
  }
}

// How long a copy button holds its tick before going back to the copy icon.
const COPY_FLASH_MS = 1400

// The copy button's transient "copied" state, next to the copy itself.
//
// CodeBlock and PayloadView each hand-rolled this, and both got the same three
// things wrong: they called `navigator.clipboard?.writeText(...)` without
// awaiting it - a second, unawaited clipboard path beside this module's - set
// `copied` unconditionally so the button said "copied" when the write had
// rejected, and left the rejection unhandled. Neither cleared its timeout on
// unmount, which matters for PayloadView because it lives in a dialog an
// operator closes while the tick is still showing.
//
// Announcing the copy comes with it: the toast is rendered into sonner's own
// live region, so a screen reader is told the copy happened, which the silent
// icon swap never did.
export function useCopyFlash(message?: string): {
  copied: boolean
  copy: (text: string) => void
} {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      clearTimeout(timer.current)
    }
  }, [])

  const copy = useCallback(
    (text: string) => {
      void copyToClipboard(text, message).then((ok) => {
        if (!ok || !alive.current) return
        setCopied(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setCopied(false), COPY_FLASH_MS)
      })
    },
    [message],
  )

  return { copied, copy }
}
