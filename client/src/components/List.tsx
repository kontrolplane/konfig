import { memo, type ComponentType, type MouseEvent, type ReactNode } from 'react'
import { Link, useNavigate, type LinkProps } from '@tanstack/react-router'
import { ChevronRight, RefreshCw, Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'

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
      {/* min-w-0 on the flex child, not just flex-1: an `<input>` carries an
          intrinsic min-content width of about twenty characters, so on a 375px
          phone the box and a sibling filter control together overflowed the bar
          rather than the box giving up its spare width. */}
      <div className="relative min-w-0 flex-1">
        <Search
          aria-hidden
          className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          // Escape clears, the way a native search field does. Only when there
          // is something to clear: an empty box hands the key on, so an Escape
          // meant for a dialog or a popover around the bar still reaches it.
          onKeyDown={(e) => {
            if (e.key === 'Escape' && value) {
              e.preventDefault()
              onChange('')
            }
          }}
          placeholder={placeholder}
          // pr-8 always, not only while the clear button shows: toggling the
          // padding moved the caret and reflowed long queries on the first
          // keystroke.
          className="h-8 pr-8 pl-8"
          aria-label={placeholder}
        />
        {/* The way back from "no matches" without selecting the query and
            deleting it. Only rendered while there is a query, so an empty bar
            has no dead control in its tab order. */}
        {value && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="clear search"
            onClick={() => onChange('')}
            // Centred with inset-y-0 + my-auto rather than top-1/2 and a
            // translate: Button's active state sets translate-y-px, which
            // replaced the -50% and dropped the control half its height on
            // every press.
            className="absolute inset-y-0 right-1 my-auto text-muted-foreground hover:text-foreground"
          >
            <X aria-hidden />
          </Button>
        )}
      </div>
      {children}
    </div>
  )
}

// Everything a click can land on inside a row that must keep its own click
// rather than being turned into a navigation.
//
// The first four (`a,button,input,[role="menuitem"]`) were the original list,
// and the `[role="menuitem"]` in it is the clue to why the rest are here:
// Radix portals its menus and dialogs to `document.body`, but React events
// still bubble along the *React* tree, so a menu item rendered inside a RowLink
// reaches this handler even though it is nowhere near the row in the DOM. The
// same is true of a Select's options and of every inch of a dialog opened from
// a row - `closest` finds them because the portalled subtree is still a DOM
// ancestor chain of its own, which is what makes this list the right shape for
// the fix.
//
// So, in three groups:
//
//   - the natively interactive elements a cell can hold. `select`, `textarea`,
//     `label` and `summary` were the gap: a row click that closes a native
//     select the operator just opened, or that fires while the browser is
//     forwarding a label click to its control, is a click the operator has no
//     way to make land.
//   - the Radix roles that are *not* rendered as a button and therefore matched
//     nothing above: `option` (SelectItem is a div), `dialog`/`alertdialog`
//     (the content panel, so reading a confirmation's description does not
//     navigate the row behind it), and the two checkable menu items.
//   - the roles Radix currently does render as a `<button>` (`combobox`,
//     `checkbox`, `switch`, `radio`, `tab`). Already covered today, listed
//     because `asChild` on a span is one prop away from silently un-covering
//     them, and the failure mode is a control that cannot be used at all.
//
// Nothing in the console renders these inside a row yet - HintTooltip's real
// `<button>` is the only control any RowLink currently holds - so this is the
// guard being correct in advance rather than a bug being fixed. The alternative
// was a `data-` opt-out at each new call site, which is the same list written
// fourteen times and forgotten once.
//
// Exported only so List.test.tsx can pin the contents: there is no DOM in the
// test run, so `closest` itself cannot be exercised, and the regression worth
// guarding is somebody trimming this back to the four selectors it started as.
export const ROW_CONTROLS = [
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="combobox"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[role="tab"]',
].join(',')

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
    const control = (event.target as HTMLElement).closest(ROW_CONTROLS)
    // A hint trigger marked passthrough is not a control the row should defer
    // to: it wraps the row's own content (see HintTooltip), so treating it as
    // one would make the widest cell in the row the one place a click does
    // nothing.
    if (control && !control.hasAttribute('data-hint-passthrough')) return
    navigate({ to, params } as never)
  }

  return (
    // focus-within carries the hover tint to the keyboard: tabbing onto the
    // name link lit only the link's own focus ring, so which row the next Enter
    // would open had to be read off a ring around one word of it.
    <TableRow onClick={onClick} className="group cursor-pointer focus-within:bg-muted/50">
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
//
// memo because it takes no props and sits in every row of every list: the
// pages poll, and each poll re-renders the whole table, so without it a
// thousand-row list rebuilt a thousand identical cell-plus-svg subtrees per
// tick. With no props to compare, the bail-out is free.
export const RowChevron = memo(function RowChevron() {
  return (
    <TableCell className="w-10 text-right">
      <ChevronRight
        aria-hidden
        className="ml-auto size-4 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
      />
    </TableCell>
  )
})

// A cell that absorbs the table's spare width and truncates rather than
// stretching the row: one per table, on the most descriptive column.
//
// A plain-string cell gets its full text as a `title`, so what the ellipsis cut
// is a hover away rather than nowhere: this column is by construction the one
// most likely to be clipped, and it is usually a description or a path an
// operator wants to read whole. A node cannot be stringified honestly, so a
// caller rendering one passes `title` itself where it matters.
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
      <div
        className={cn('truncate', className)}
        title={title ?? (typeof children === 'string' ? children : undefined)}
      >
        {children}
      </div>
    </TableCell>
  )
}

// Placeholder rows while the list loads.
//
// The placeholders are decoration and had no accessibility story at all: six
// grey bars in six rows announced as six blank rows of a table, so the one
// reading that could not see them was "this table has rows and they are all
// empty" - which is the empty state, said with more confidence than the page
// has any right to.
//
// What replaces it: every row past the first is `aria-hidden`, so the table
// announces as one row rather than six; the Skeletons themselves are hidden
// too (`ui/skeleton.tsx` now defaults that, and it is still passed here because
// `ui/` is shadcn-generated and a regeneration would take the default with it);
// and that row's cell
// carries the single `role="status"` node for the whole surface, with sr-only
// text naming what is on its way. One announcement per surface, not one per
// skeleton, which is the pattern `features/agents/components/TestReport.tsx`
// and `features/profiles/components/ProfileDryRunDialog.tsx` already use.
//
// The status node sits inside the first row rather than in a row of its own on
// purpose: an extra `<tr>` for sr-only text is a real row with a real border
// in the visual layout, and the point of a skeleton is that nothing moves when
// the data lands.
//
// `label` is the plural noun being loaded ("agents", "reactors"). It is
// optional because ListLoading is called from fourteen pages that do not pass
// one, and "loading the list" is at least not a claim about the data.
export function ListLoading({
  colSpan,
  rows = 3,
  label = 'the list',
}: {
  colSpan: number
  rows?: number
  label?: string
}) {
  return (
    <>
      {Array.from({ length: rows }).map((_, i) => (
        <TableRow key={i} aria-hidden={i > 0 || undefined} className="hover:bg-transparent">
          <TableCell colSpan={colSpan}>
            <Skeleton aria-hidden className="h-5 w-full" />
            {i === 0 && <span role="status" className="sr-only">{`loading ${label}`}</span>}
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
    // px-6 here rather than at each call site. `ListEmpty` wraps this in a
    // TableCell, which brings its own horizontal padding, so the table path was
    // always fine - but the card path (`<Card className="py-16">` on the agents
    // list, the agent state tab, the dashboard) supplies none: Card's own
    // padding lives on CardContent, which this does not use. Rendered at a
    // 340px card the hint started 3px from the card's border and ran to the
    // other edge; `max-w-sm` hid it at any card wider than 24rem, which is why
    // it survived review. The fleet list had patched it locally, which is the
    // tell that it belongs here.
    <div className="mx-auto flex max-w-sm flex-col items-center gap-3 px-6 text-center">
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
// different message from "there is nothing here yet". The second sentence is
// the next action: a filtered-out list looks exactly like a list that lost its
// data, and the way out is the one thing the row can say that the table cannot.
export function ListNoMatches({ colSpan, label }: { colSpan: number; label: string }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell
        colSpan={colSpan}
        className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
      >
        no {label} match your search. clear the filter to see all of them.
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
//
// `onRetry` is optional and adds the one action this state has. Without it an
// operator's only way to ask again was reloading the whole page, which throws
// away the filter and the page they were on. `retrying` disables the button
// while that request is out, so a double click is one fetch and the spinner is
// the answer to "did that do anything" - an error that is retried and fails
// again otherwise renders exactly the same row.
export function ListError({
  colSpan,
  subject,
  onRetry,
  retrying = false,
}: {
  colSpan: number
  subject: string
  onRetry?: () => unknown
  retrying?: boolean
}) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell
        colSpan={colSpan}
        className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
      >
        <p>{subject} could not be loaded; the request to the controlplane failed.</p>
        {onRetry && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void onRetry()}
            disabled={retrying}
            aria-busy={retrying}
          >
            <RefreshCw aria-hidden className={cn(retrying && 'animate-spin')} />
            retry
          </Button>
        )}
      </TableCell>
    </TableRow>
  )
}

// The five states of §1 as one declarative primitive, and the reason it exists
// rather than five exports a page branches between by hand.
//
// Fourteen list pages each re-typed the same four conditions above their rows -
// `isPending && <ListLoading/>`, `isError && <ListError/>`,
// `all.length === 0 && <ListEmpty/>`, `shown.length === 0 && <ListNoMatches/>`
// - and the *order* of those conditions is the whole contract. A page that
// reaches the empty branch before the error branch renders the first-run panel
// on an unreachable controlplane, which sends an operator to fix a config repo
// that is fine while the broken thing says nothing. That is the exact bug
// `features/list-failure.test.tsx` exists to catch, and re-typing the guard
// fourteen times is how it got in. Written once, it cannot be got wrong at a
// call site.
//
// It renders the `<TableBody>` itself rather than a fragment of rows, because
// the element whose content is being swapped is the one that has to carry
// `aria-busy` (§2). A fragment has nothing to hang it on, and leaving it to the
// call site puts the accessibility of the loading state back in fourteen
// places, which is the problem this is here to solve.
//
// The branch is exclusive: the error row replaces the rows rather than sitting
// above them. The rejected alternative was to keep stale rows whenever the
// query still holds data, so that a single failed poll on a 5s interval does
// not blank a populated table - but it also means the two readings render at
// once, and contradictory instructions in adjacent rows of one table is worse
// than either alone. A page that would rather keep its rows can still say so
// by passing `isError` that accounts for the data it has.
export function ListBody({
  state,
  rows,
  filtered = false,
  colSpan,
  subject,
  label = subject,
  empty,
  skeletonRows,
  children,
}: {
  // Shaped so a TanStack query result satisfies it structurally: a page can
  // pass `state={query}` and get the two flags that matter. `isPending`, never
  // `isLoading` - v5's `isLoading` is `isPending && isFetching`, which is false
  // during the first load of a query that has been given placeholder data.
  //
  // `refetch` and `isFetching` are optional and also come for free with a query
  // result: when present the error row offers a retry, and the button holds a
  // pending state while it runs. A page that composes its own flags (two
  // queries behind one table) leaves them out and gets the row as before.
  state: {
    isPending: boolean
    isError: boolean
    refetch?: () => unknown
    isFetching?: boolean
  }
  // How many rows the page is about to render, after its own filtering.
  rows: number
  // Whether a filter is currently narrowing the list, which is what separates
  // "nothing here yet" from "your search excluded everything".
  //
  // A count of the unfiltered items was the obvious alternative and is wrong
  // for half the pages: jobs and audit filter server-side, so they never hold
  // an unfiltered total to compare against. "is a filter active" is knowable
  // everywhere.
  filtered?: boolean
  colSpan: number
  // The plural noun the error sentence names - "<subject> could not be
  // loaded". The audit page's is "the audit log".
  subject: string
  // The plural noun the search and loading sentences name - "no <label> match
  // your search", "loading <label>". Usually the same word as `subject`, which
  // is why it defaults to it; audit is the case where they differ ("entries").
  label?: string
  // The first-run panel: what this list is, and how something gets into it.
  empty: { icon: ComponentType<{ className?: string }>; title: string; hint: ReactNode }
  // Only for a page whose rows are tall enough that three placeholders leave
  // the card visibly shorter than the data will.
  skeletonRows?: number
  children?: ReactNode
}) {
  return (
    <TableBody aria-busy={state.isPending}>
      {state.isPending ? (
        <ListLoading colSpan={colSpan} rows={skeletonRows} label={label} />
      ) : state.isError ? (
        <ListError
          colSpan={colSpan}
          subject={subject}
          onRetry={state.refetch}
          retrying={state.isFetching}
        />
      ) : rows === 0 ? (
        filtered ? (
          <ListNoMatches colSpan={colSpan} label={label} />
        ) : (
          <ListEmpty colSpan={colSpan} icon={empty.icon} title={empty.title} hint={empty.hint} />
        )
      ) : (
        children
      )}
    </TableBody>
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
        {loading ? (
          // The skeleton is hidden and the word is what is announced, because
          // the whole line is one link: without this the inventory read as
          // "files" with no count at all, which is the same reading as a count
          // of nothing. Not a `role="status"` - the source page draws seven of
          // these at once, and seven live regions announcing in turn is the
          // noise §2 exists to stop. As part of the link's accessible name it
          // is read when the operator arrives at the line instead.
          <>
            <Skeleton aria-hidden className="h-4 w-6" />
            <span className="sr-only">loading</span>
          </>
        ) : (
          (count ?? '—')
        )}
      </span>
      <ChevronRight
        aria-hidden
        className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
      />
    </Link>
  )
}
