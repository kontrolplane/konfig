import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { AlertTriangle, ArrowRight } from 'lucide-react'

// A fleet alarm that doubles as the jump to the agents list: the operator's next
// question after a bad number is always "which machines?".
export function AlertBanner({
  headline,
  detail,
  to = '/agents',
}: {
  headline: ReactNode
  detail: string
  // Where the banner sends the reader. A banner that counts something and lands
  // on a page that does not show it makes them find it again by hand, which is
  // the same complaint the stat tiles' own filters answer.
  to?: string
}) {
  return (
    <Link
      to={to}
      // focus-ring rather than the browser default: this is the first
      // interactive thing on the page an operator lands on, and it was the one
      // link on the dashboard with no focus treatment at all, so tabbing into
      // it showed a ring of a different weight from every other link.
      className="focus-ring flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive transition-colors hover:bg-destructive/10"
    >
      <AlertTriangle aria-hidden className="size-4 shrink-0" />
      <span className="font-medium">{headline}</span>
      {/* Not /70: the detail carries the explanatory half of the message, and at
          70% over bg-destructive/5 it was the lowest-contrast text on the page.
          Weight, not opacity, is what separates it from the headline. */}
      <span className="font-normal text-destructive/90">{detail}</span>
      <ArrowRight aria-hidden className="ml-auto size-4 shrink-0" />
    </Link>
  )
}
