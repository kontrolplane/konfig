import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

// A dashboard panel: a titled header with an optional "view all" link and a
// status slot, wrapping one preview table (or, for the converge timeline, a
// chart).
//
// It used to own the panel's five states as well - an `empty` node, an
// `isEmpty` boolean and an `error` slot - and the reasoning behind that `error`
// slot is worth keeping, because it is what the panels are still held to:
// emptiness and failure were once funnelled through one muted line, so "could
// not load orchestration runs." and "no runs yet." rendered identically and a
// dead controlplane was indistinguishable from a fleet that has never run
// anything. Those two send an operator to opposite places.
//
// They are gone from here because `ListBody` (@/components/List) is that same
// distinction written once for the fourteen list pages, and it carries the
// parts this card never had: the branch order that stops a failed fetch
// rendering the first-run panel, `aria-busy` on the element whose content
// actually swaps, a skeleton in the table's own shape, and one `role="status"`
// per surface. Each panel now hands its query straight to it, so a panel on
// this page and the full page behind it cannot drift. What is left here is
// chrome.
export function SectionCard({
  title,
  to,
  status,
  // Only for a panel whose body is not a table. `ListBody` puts `aria-busy` on
  // the `tbody`, which is the element whose content is being swapped, and a
  // second one out here would mark the same surface busy twice.
  busy,
  // The table case, which is four of the five panels: the card's horizontal
  // padding is dropped so the rows and the header rule run to the card's edges,
  // the way ListCard does it for a full-page list.
  bleed = true,
  children,
}: {
  title: string
  to?: string
  status?: ReactNode
  busy?: boolean
  bleed?: boolean
  children: ReactNode
}) {
  return (
    <Card>
      {/* gap-2 and a wrapping action slot: a stream panel's slot can hold a
          reconnect button, its badge and the view-all link at once, and at
          360px that row no longer fit beside the title. It now drops onto a
          second line, right-aligned, rather than pushing the card wide. */}
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        {/* asChild so the panel title is the heading it already looks like.
            Eight panels sit under this page's one h1 and not one of them
            claimed a level, so a screen reader had no way to move between
            them - and an h2 of its own would have re-typed CardTitle's
            typography, which is how the panel titles and the card titles
            around them drift apart. */}
        <CardTitle asChild>
          <h2>{title}</h2>
        </CardTitle>
        {(status || to) && (
          <CardAction className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {status}
            {to && (
              // Four of these links sit on one page, so the name carries the
              // panel it belongs to rather than four identical "view all"s.
              <Link
                to={to}
                aria-label={`view all ${title}`}
                className="focus-ring inline-flex items-center gap-1 rounded-sm text-ui text-muted-foreground hover:text-foreground"
              >
                view all
                <ArrowRight aria-hidden className="size-3" />
              </Link>
            )}
          </CardAction>
        )}
      </CardHeader>
      <CardContent aria-busy={busy} className={cn(bleed && 'px-0')}>
        {children}
      </CardContent>
    </Card>
  )
}
