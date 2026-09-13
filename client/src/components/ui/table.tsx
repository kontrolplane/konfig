"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div
      data-slot="table-container"
      className="relative w-full overflow-x-auto"
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b", className)}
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
        // "label-text", not an import from @/components/typography: a ui/
        // primitive reaching back into app code inverts the layering, and this
        // utility exists in index.css precisely so it does not have to.
        "label-text",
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
