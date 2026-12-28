import type { ReactNode } from 'react'
import { Link2Icon } from 'lucide-react'

// A section heading's text as a link to its own section, so a reader can copy
// the address of the part they want to quote. Goes *inside* the heading, never
// around it: the heading keeps its place in the document outline and the link
// is its content.
//
// The link icon appears on hover and on keyboard focus only. It is decoration
// on something that already reads as a heading; drawn permanently, seventeen
// (or thirty-five) icons down the column read as a list of external links.
//
// Shared by the documentation and the in-app legal page, which used to differ
// here: the documentation's headings were anchors and the legal page's were
// plain text, so the same "copy a link to this section" habit worked on one
// reading page and silently not on the other.
export function HeadingAnchor({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="focus-ring group inline-flex w-fit items-center gap-2 rounded-sm">
      {children}
      <Link2Icon
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
      />
    </a>
  )
}
