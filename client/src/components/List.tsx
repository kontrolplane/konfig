import type { ComponentType, MouseEvent, ReactNode } from 'react'
import { Link, useNavigate, type LinkProps } from '@tanstack/react-router'
import { ChevronRight, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { TableCell, TableRow } from '@/components/ui/table'

// Shared chrome for the configuration list pages (profiles, values, modules,
// files, reactors, orchestrations, schedules). They all render the same shape:
// a search box, one full-width table on a card, a skeleton while loading, an
// empty state, and rows that navigate, so it lives here once instead of being
// re-typed on every page.

// The card a list table sits on. Same surface as the agent cards, with the
// card's own padding removed so the table's edges meet the card's.
export function ListCard({ children, className }: { children: ReactNode; className?: string }) {
  return <Card className={cn('gap-0 p-0', className)}>{children}</Card>
}

// The filter bar above a list. Full width, like the agents toolbar, so the
// section reads the same on a wide screen.
export function ListSearch({
  value,
  onChange,
  placeholder,
  children,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  children?: ReactNode
}) {
  return (
    <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:items-center">
      <div className="relative flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="h-8 pl-8"
          aria-label={placeholder}
        />
      </div>
      {children}
    </div>
  )
}

// A row that navigates on click. The name cell holds the real link (see
// RowName), so the keyboard and screen-reader path is an anchor and this row
// click is only a mouse convenience, with no second tab stop.
export function RowLink({
  to,
  params,
  children,
}: {
  to: LinkProps['to']
  params?: LinkProps['params']
  children: ReactNode
}) {
  const navigate = useNavigate()

  // Leave modified clicks (open in a new tab/window) and any click that landed
  // on a control of its own (the name link, a delete button) to the browser and
  // that control; otherwise the row would hijack them.
  function onClick(event: MouseEvent<HTMLTableRowElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const control = (event.target as HTMLElement).closest('a,button,input,[role="menuitem"]')
    // A hint trigger marked passthrough is not a control the row should defer
    // to: it wraps the row's own content (see HintTooltip), so treating it as
    // one would make the widest cell in the row the one place a click does
    // nothing.
    if (control && !control.hasAttribute('data-hint-passthrough')) return
    navigate({ to, params } as never)
  }

  return (
    <TableRow onClick={onClick} className="group cursor-pointer">
      {children}
    </TableRow>
  )
}

// The first cell of a RowLink: the entity's name as a genuine link.
export function RowName({
  to,
  params,
  children,
  className,
}: {
  to: LinkProps['to']
  params?: LinkProps['params']
  children: ReactNode
  className?: string
}) {
  return (
    <TableCell className={cn('font-medium', className)}>
      <Link
        to={to}
        params={params}
        className="focus-ring rounded-sm underline-offset-4 hover:underline"
      >
        {children}
      </Link>
    </TableCell>
  )
}

// The trailing affordance of a RowLink, matching the agent cards.
export function RowChevron() {
  return (
    <TableCell className="w-10 text-right">
      <ChevronRight
        aria-hidden
        className="ml-auto size-4 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
      />
    </TableCell>
  )
}

// A cell that absorbs the table's spare width and truncates rather than
// stretching the row: one per table, on the most descriptive column.
export function RowFill({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <TableCell className="w-full max-w-0">
      <div className={cn('truncate', className)}>{children}</div>
    </TableCell>
  )
}

// Placeholder rows while the list loads.
export function ListLoading({ colSpan, rows = 3 }: { colSpan: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, i) => (
        <TableRow key={i} className="hover:bg-transparent">
          <TableCell colSpan={colSpan}>
            <Skeleton className="h-5 w-full" />
          </TableCell>
        </TableRow>
      ))}
    </>
  )
}

// The icon-circle/title/hint block, on its own so it is not table-only. Five
// pages rendered a copy of this: three inside a TableCell (which is what
// ListEmpty wraps), and two on a bare Card - the agent list, which is cards
// rather than a table, and the agent state tab. The two copies outside the
// table had drifted to a different design (a p-3 circle and a size-6 icon
// against this size-10/size-5 one), so the same state was two shapes depending
// on which page an operator was standing on.
//
// `tone` is why a failed fetch can share the layout without sharing the
// reading: an error gets the destructive circle, so it is not mistaken for the
// thing it is the opposite of.
export function EmptyState({
  icon: Icon,
  title,
  hint,
  tone = 'default',
}: {
  icon: ComponentType<{ className?: string }>
  title: string
  hint: ReactNode
  tone?: 'default' | 'error'
}) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-3 text-center">
      <div
        className={cn(
          'flex size-10 items-center justify-center rounded-full',
          tone === 'error'
            ? 'bg-destructive/10 text-destructive'
            : 'bg-muted text-muted-foreground',
        )}
      >
        <Icon aria-hidden className="size-5" />
      </div>
      <div className="space-y-1">
        <p className="font-medium">{title}</p>
        <p className="text-sm text-muted-foreground">{hint}</p>
      </div>
    </div>
  )
}

// The first-run empty state: what this list is, and how something gets into it.
export function ListEmpty({
  colSpan,
  icon,
  title,
  hint,
  tone,
}: {
  colSpan: number
  icon: ComponentType<{ className?: string }>
  title: string
  hint: ReactNode
  tone?: 'default' | 'error'
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={colSpan} className="whitespace-normal py-12">
        <EmptyState icon={icon} title={title} hint={hint} tone={tone} />
      </TableCell>
    </TableRow>
  )
}

// The empty state that means "your filter excluded everything", which is a
// different message from "there is nothing here yet".
export function ListNoMatches({ colSpan, label }: { colSpan: number; label: string }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell
        colSpan={colSpan}
        className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
      >
        no {label} match your search.
      </TableCell>
    </TableRow>
  )
}

// The state a failed fetch owns, and the reason it is not ListEmpty: an empty
// list sends an operator to their konfig.hcl, an error sends them to the
// controlplane. Seven pages hand-rolled this row in four different wordings,
// two of them missing `whitespace-normal` - so on a narrow window the message
// was pinned to one line and forced the table to scroll sideways to read it.
//
// `subject` is the plural noun this list holds ("reactors", "files").
export function ListError({ colSpan, subject }: { colSpan: number; subject: string }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell
        colSpan={colSpan}
        className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
      >
        {subject} could not be loaded; the request to the controlplane failed.
      </TableCell>
    </TableRow>
  )
}

// The count of items declared in the git source, as one line of the source
// page's inventory: label, count, and a link through to the list.
export function InventoryRow({
  to,
  label,
  count,
  loading,
  icon: Icon,
}: {
  to: LinkProps['to']
  label: string
  count?: number
  // Without this a controlplane that is down renders the same em dash as one
  // that is mid-fetch, and the source page's inventory reads as "nothing is
  // declared" rather than "we could not ask".
  loading?: boolean
  icon: ComponentType<{ className?: string }>
}) {
  return (
    <Link
      to={to}
      className="focus-ring-inset group flex items-center gap-3 px-4 py-2.5 text-sm transition-colors hover:bg-muted/40 focus-visible:bg-muted/40"
    >
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{label}</span>
      <span className="ml-auto tabular-nums text-muted-foreground">
        {loading ? <Skeleton className="h-4 w-6" /> : (count ?? '—')}
      </span>
      <ChevronRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
      />
    </Link>
  )
}
