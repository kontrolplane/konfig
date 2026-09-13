import { createContext, useContext } from 'react'
import type { ComponentProps, ComponentType, MouseEvent, ReactNode } from 'react'
import { Link, useNavigate, type LinkProps } from '@tanstack/react-router'
import { ChevronRight, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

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

// One column of a list table: what its header says, and how its cells sit.
//
// It is a description rather than markup because three things have to agree
// about it and only one of them is the header - the header cell, the skeleton
// that stands in for the table while it loads, and the `colSpan` every state
// row needs. Pages were keeping those in step by hand, with a `COLUMNS`
// constant next to the table that had to equal the number of `<TableHead>`s
// above it (the files page computed `canDelete ? 6 : 5`).
export type ListColumn = {
  // The header text. Left off for a column that carries an affordance rather
  // than data - the trailing chevron, a delete button - which then renders an
  // empty head that announces nothing rather than a blank column name.
  label?: string
  align?: 'right'
  // A width class for a column that should not absorb any of the spare space
  // (`w-10` for the chevron).
  width?: string
}

// How ListStates and ListLoading learn the column shape without being handed it
// again at every call site. Null when a table was not built through ListTable,
// which is why both of them still accept an explicit span.
const ColumnsContext = createContext<ListColumn[] | null>(null)

// A list table: the card, the table, the header built from `columns`, and the
// body. Children are the body rows - a ListStates followed by the caller's own
// rows.
//
// The point of taking the columns rather than the header markup is that the
// span is then derived from the same array the header is, so the two cannot
// disagree. Thirteen pages used to declare the count by hand.
export function ListTable({
  columns,
  children,
  className,
  caption,
}: {
  columns: ListColumn[]
  children: ReactNode
  className?: string
  // What this table is, for a reader who cannot see the page around it.
  //
  // Rendered sr-only. The header row names the columns but nothing names the
  // table, so a screen reader announcing "table, 5 columns" gives no way to tell
  // one from another on a page that carries two - and the surrounding PageHeader
  // is not part of the table's accessible name. Optional, because a page with a
  // single obvious table loses nothing by leaving it off.
  caption?: string
}) {
  return (
    <ColumnsContext.Provider value={columns}>
      <ListCard className={className}>
        <Table>
          {caption && <TableCaption className="sr-only">{caption}</TableCaption>}
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              {columns.map((column, i) => (
                <TableHead
                  key={i}
                  aria-hidden={column.label == null ? true : undefined}
                  className={cn(column.align === 'right' && 'text-right', column.width)}
                >
                  {column.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>{children}</TableBody>
        </Table>
      </ListCard>
    </ColumnsContext.Provider>
  )
}

// The filter bar above a list. Full width, like the agents toolbar, so the
// section reads the same on a wide screen.
export function ListSearch({
  value,
  onChange,
  placeholder,
  children,
  disabled,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  children?: ReactNode
  // For the first load, where the toolbar is rendered so the table does not get
  // shoved down the page when it appears - but there is nothing to filter yet,
  // so an enabled box would take a query and narrow an empty list to nothing.
  disabled?: boolean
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
          disabled={disabled}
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
//
// `title` is on the component rather than left to the call site because the
// cell's whole job is to cut text off, and the tooltip is the only way to read
// the rest of it. As an opt-in it was remembered on four of the five truncating
// columns in the console and forgotten on the fifth (the jobs list's trigger,
// an arbitrary-length reactor or schedule name), so the affordance travels with
// the component now.
export function RowFill({
  children,
  className,
  title,
}: {
  children: ReactNode
  className?: string
  title?: string
}) {
  return (
    <TableCell className="w-full max-w-0">
      <div title={title} className={cn('truncate', className)}>
        {children}
      </div>
    </TableCell>
  )
}

// Placeholder rows while the list loads.
//
// It takes the column shape rather than a span wherever it can get one (from
// ListTable, through the context, or passed directly) and emits one cell per
// column, so the placeholder has the same grid as the table it stands in for.
// As a single `colSpan` cell it was three full-width grey bars in front of a
// five-to-eight column table with right-aligned numbers and a fixed chevron
// column: nothing about the shape that was coming was previewed, and the card
// jumped when it arrived. `colSpan` is still accepted for a table that is not
// built from a column list.
export function ListLoading({
  columns,
  colSpan,
  rows = 3,
}: {
  columns?: ListColumn[]
  colSpan?: number
  rows?: number
}) {
  const inherited = useContext(ColumnsContext)
  const shape = columns ?? inherited

  return (
    <>
      {Array.from({ length: rows }).map((_, i) => (
        <TableRow key={i} className="hover:bg-transparent">
          {shape ? (
            shape.map((column, c) => (
              <TableCell
                key={c}
                className={cn(column.align === 'right' && 'text-right', column.width)}
              >
                <Skeleton className={skeletonShape(column)} />
              </TableCell>
            ))
          ) : (
            <TableCell colSpan={colSpan ?? 1}>
              <Skeleton className="h-5 w-full" />
            </TableCell>
          )}
        </TableRow>
      ))}
    </>
  )
}

// A placeholder the width of the data it is standing in for: a number is short
// and sits against the right edge, an affordance column is an icon, and
// everything else fills its column.
function skeletonShape(column: ListColumn): string {
  if (column.label == null) return 'ml-auto size-4'
  if (column.align === 'right') return 'ml-auto h-5 w-12'
  return 'h-5 w-full'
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

// The same state on a card, for a section that is not a table: the agent list
// (which is cards rather than rows), the dashboard's panels, the agent state
// tab. EmptyState was correctly lifted out of the table but the card around it
// was not, so `<Card className="py-16"><EmptyState /></Card>` was written five
// times - one of them already factored into a private local helper that is
// exactly this - and two more cards used py-10 for the same role, so the same
// state was two heights depending on which page an operator was standing on.
export function CardEmptyState(props: ComponentProps<typeof EmptyState>) {
  return (
    <Card className="py-16">
      <EmptyState {...props} />
    </Card>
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

// The whole four-state ladder as the one decision it actually is: loading,
// failed, empty, or filtered to nothing - exactly one of them, in the order
// that makes each true.
//
// It exists because the four rows above were exported without anything to
// arrange them, so thirteen pages re-typed the chain and it had already
// diverged: the modules page guarded the error with `{isError && …}` and the
// reactors page with `{!isLoading && isError && …}`, the audit page ordered the
// branches differently again, and every one of them also carried a hand-counted
// `colSpan`. That is four boolean conditions, an ordering convention and an
// integer for a new page author to get right before their first row renders.
//
// `total`/`shown` are the counts either side of the page's own filter, which is
// what separates "nothing here yet" (send them to their konfig.hcl) from "your
// search excluded it" (send them to the search box). `filtered` is the same
// question for a list the controlplane filtered for us, where the unfiltered
// count is not something the page knows - the audit log is the only one.
export function ListStates({
  isLoading,
  isError,
  subject,
  shown,
  total,
  filtered,
  empty,
  colSpan,
  rows,
}: {
  isLoading: boolean
  isError: boolean
  // The plural noun this list holds ("reactors", "artifacts"): it names both
  // the failure and the empty search.
  subject: string
  // How many rows the caller is about to render.
  shown: number
  // How many there are before the caller's filter. Omitted by a page that has
  // no filter.
  total?: number
  // For a list filtered server-side: is a filter narrowing it right now?
  filtered?: boolean
  empty: {
    icon: ComponentType<{ className?: string }>
    title: string
    hint: ReactNode
  }
  // Only for a table that is not built through ListTable; otherwise the span
  // comes from the same column list the header does.
  colSpan?: number
  rows?: number
}) {
  const columns = useContext(ColumnsContext)
  const span = colSpan ?? columns?.length ?? 1

  if (isLoading) return <ListLoading colSpan={span} rows={rows} />

  // Before the emptiness is explained, because a failed fetch is not an empty
  // repo: "no reactors yet" on an unreachable controlplane sends an operator to
  // fix a konfig.hcl that is fine, while the thing that is actually broken says
  // nothing at all.
  if (isError) return <ListError colSpan={span} subject={subject} />

  if (shown > 0) return null

  // The operator's own filter is what excluded everything: telling them the
  // list is empty here sends them looking for a problem that is a search box
  // away.
  if (filtered ?? (total ?? 0) > 0) return <ListNoMatches colSpan={span} label={subject} />

  return <ListEmpty colSpan={span} {...empty} />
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
