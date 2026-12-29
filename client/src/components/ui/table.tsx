"use client"

import * as React from "react"

import { labelClass } from "@/components/typography"
import { cn } from "@/lib/utils"

// tabular-nums on the table rather than per cell: nearly every column this
// console tabulates is a count, a duration, a version or a relative time, and
// the lists poll every 5-10s - with proportional digits a "9s ago" turning into
// "10s ago" or a count ticking from 11 to 12 shifts the cell's text sideways
// under the reader, and a column of counts does not line up on its digits.
// Space Grotesk ships tabular figures and JetBrains Mono is tabular already, so
// nothing but the digit advance changes. A cell that wants proportional figures
// can still say `proportional-nums`.
//
// scrollbar-subtle on the container (see index.css): a wide table scrolls
// inside its card rather than pushing the page, and the full-weight platform bar
// under the last row read as one more row.
//
// `stickyHeader` is for the few tables that run long - the live event tail (up
// to 200 rows), an agent's packages (50 a page), the advisory list. A header
// cannot stick to the page from inside this container: the horizontal scroll
// above makes it a scroll box, and a sticky element sticks to its nearest one.
// Dropping that scroll to get page-level stickiness would push wide tables out
// of the page on a phone, which is the worse failure, so these tables instead
// get a height-capped region of their own with the header pinned inside it.
// The region is a tab stop with a name, because a scrollable area a keyboard
// cannot reach is content a keyboard user cannot read (and axe's
// scrollable-region-focusable says so). The pinned header needs an opaque
// background or rows show through it, and an inset shadow for its rule,
// because a collapsed table border belongs to the row and scrolls away with it.
// Its focus ring is drawn by the card around it (index.css), not on itself: an
// inset ring on the region is painted under the pinned header, which hid the
// top edge of the one indicator saying where focus is.
function Table({
  className,
  stickyHeader = false,
  regionLabel,
  ...props
}: React.ComponentProps<"table"> & {
  stickyHeader?: boolean
  // The region's accessible name when stickyHeader makes it a tab stop.
  regionLabel?: string
}) {
  return (
    <div
      data-slot="table-container"
      className={cn(
        "relative w-full overflow-x-auto scrollbar-subtle",
        stickyHeader &&
          "outline-none max-h-[min(70svh,56rem)] overflow-y-auto [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-10 [&_thead]:bg-card [&_thead]:shadow-[inset_0_-1px_0_var(--color-border)]"
      )}
      {...(stickyHeader
        ? { role: "region", tabIndex: 0, "aria-label": regionLabel }
        : {})}
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm tabular-nums", className)}
        {...props}
      />
    </div>
  )
}

// `[&_tr]:hover:bg-transparent` because TableRow carries the row hover for every
// row it renders, the header's included - so pointing at the column names lit
// them up exactly like a data row, which reads as "this is clickable" on the one
// row in the table that never is. The descendant selector out-specifies the
// row's own hover class, so the header opts out without TableRow needing to know
// where it sits.
function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b [&_tr]:hover:bg-transparent", className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t bg-muted/50 font-medium [&>tr]:last:border-b-0",
        className
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted",
        className
      )}
      {...props}
    />
  )
}

// A deliberate extension for "tables": the canonical header style is baked into
// the primitive so every table shares one without each call site repeating it.
//
// Mono and sentence case, not semibold uppercase sans.
//
// A column header is a label, and index.css already reserves JetBrains Mono for
// exactly that role - labels, badges, tags, code - so the header was the one
// label in the console still set in the body face. Uppercase made it worse: at
// semibold with wide tracking it carried more weight than the data underneath,
// so the eye met the column names before the hosts, and it was heavier than the
// text-2xs medium style the section headings above the very same table use.
//
// Dropping the caps also lets the header inherit the app's lowercase voice
// rather than shouting over it. Size stays a step below the cells and colour
// stays muted, which is what separates header from data now that weight no
// longer does it.
function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      scope="col"
      data-slot="table-head"
      className={cn(
        "px-4 py-3 text-left align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        labelClass,
        className
      )}
      {...props}
    />
  )
}

function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        // A deliberate extension: canonical cell padding px-4 py-3.
        "px-4 py-3 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        className
      )}
      {...props}
    />
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
