import { useCallback, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { LockIcon, RefreshCw, ScrollTextIcon } from 'lucide-react'
import { isApiError } from '@/lib/api'
import { isManager } from '@/lib/api/types'
import { cn } from '@/lib/utils'
import { auditQuery } from '@/features/audit/queries'
import { userQuery } from '@/features/account/queries'
import {
  AUDIT_ACTIONS,
  AUDIT_FILTER_INITIAL,
  AUDIT_WINDOWS,
  actorLabel,
  auditOutcomeVariant,
  auditRequest,
  changeAuditFilter,
  detailChips,
  isPerson,
  type AuditFilterState,
  type AuditWindow,
} from '@/features/audit/audit'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { PageHeader } from '@/components/PageHeader'
import { Pagination } from '@/components/Pagination'
import { subtextClass } from '@/components/typography'
import { EmptyState, ListBody, ListCard, ListSearch, RowFill } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 6

// How many characters of an action fit the column above before it truncates.
// 11rem at the console's mono size is ~21 characters; the longest action konfig
// records is `orchestration.run` at 17, so in practice this only fires for an
// action from a controlplane newer than this build.
const ACTION_INLINE = 21
// The same page length the jobs list uses: two paginated read-only logs that
// disagree on how many rows a page holds make the pager read as a different
// control on each.
const LIMIT = 25

// The route is manager-gated on the controlplane, which would answer 403; the
// page says so itself rather than rendering an empty table over an error, the
// same way the converge button is hidden for a member rather than shown and
// failing.
//
// That gate is this page's sixth state, and the rest of the console has no
// equivalent. Five of the six leave the table with no rows, and the two the
// denial must never be mistaken for are the ones that make a claim about the
// org: "nothing recorded yet" told to a member who simply cannot read the log
// is a false statement about the fleet's history, and "the audit log could not
// be loaded" sends them to debug a controlplane that is working exactly as
// configured. So the notice replaces the page rather than sitting in a row of
// the table, and it says who may read the log and who to ask.
//
// It is a hint, not the enforcement. The role is read from `/user` (the
// server's own record of it) rather than from the JWT the cookie carries, which
// `lib/auth.tsx` can only decode unverified - but either way a client-side
// check is advice to the operator, and `pkg/handlers/audit.go` is what actually
// refuses: `requireManager` answers 403 before the query runs. Both halves
// matter here, which is why a 403 from the read itself also renders this notice
// (see `forbidden` below).
// A detail chip as its two halves, for display only. `detailChips` returns
// `key=value` and its tests pin that shape, so the split happens here rather
// than widening the contract: the key is the label and the value is the record,
// and they are not read with equal weight.
//
// Split on the *first* `=` because a value can contain more of them - a
// selector is `selector=role=edge,environment=production`, which is the case
// that makes a naive split lose everything after the second one.
function chipKey(chip: string): string {
  const at = chip.indexOf('=')
  return at === -1 ? '' : chip.slice(0, at + 1)
}

function chipValue(chip: string): string {
  const at = chip.indexOf('=')
  return at === -1 ? chip : chip.slice(at + 1)
}

export function View() {
  // One value, not three: narrowing a filter has to reset the page index, and
  // the window's `since` instant is pinned when it is chosen rather than
  // recomputed per render (see audit.ts - recomputing it made the query key
  // change on every render and the page refetched forever).
  const [filter, setFilter] = useState<AuditFilterState>(AUDIT_FILTER_INITIAL)
  const [search, setSearch] = useState('')

  const { data: user } = useQuery(userQuery())
  // Optimistic while the account read is in flight or has failed, and
  // deliberately so: the alternative - treating an unknown role as a member -
  // flashes "you do not have access" at every owner on a cold load, which is a
  // false claim made in the one place on the page that must not make one. An
  // unknown role instead asks, and a real 403 from the read is what turns the
  // notice on.
  const allowed = user ? isManager(user.role) : true

  const audit = useQuery({ ...auditQuery(auditRequest(filter, LIMIT)), enabled: allowed })
  const { data, isPending, isFetching, isPlaceholderData, error, refetch } = audit

  // A permission denial the account read did not predict. `ListError` would name
  // the controlplane for this, which is the wrong direction to send somebody: the
  // request arrived, was understood, and was refused.
  const forbidden = isApiError(error) && error.status === 403

  const fetched = data?.entries ?? []
  const total = data?.total ?? 0

  // The action and window filters are answered by the controlplane; the free-text
  // box narrows the page in hand. This is the one log with an actor and a target
  // column, and those are exactly what an incident review types a name into,
  // which is why it is worth having even scoped to the current page.
  const query = search.trim().toLowerCase()
  const entries =
    query === ''
      ? fetched
      : fetched.filter(
          (entry) =>
            entry.action.toLowerCase().includes(query) ||
            actorLabel(entry).toLowerCase().includes(query) ||
            (entry.target ?? '').toLowerCase().includes(query),
        )

  const hasFilter = query !== '' || filter.action !== 'all' || filter.window !== 'all'

  // Both filters reset to the first page: staying on page 4 of an unfiltered log
  // after narrowing to one action lands on an empty page that reads as "nothing
  // happened" rather than "you are past the end". changeAuditFilter owns that
  // rule so it is one function with a test rather than two handlers that have to
  // remember.
  const changeAction = (value: string) => setFilter((f) => changeAuditFilter(f, { action: value }))
  const changeWindow = (value: AuditWindow) =>
    setFilter((f) => changeAuditFilter(f, { window: value }))

  // useCallback for a real dependency identity, not decoratively: Pagination
  // runs an effect keyed on `onPageChange` to drag a reader back from a page
  // past the end of a shrunken result, and a fresh closure every render re-runs
  // that effect every render.
  const goToPage = useCallback((page: number) => setFilter((f) => ({ ...f, page })), [])

  if (!allowed || forbidden) {
    return (
      <div>
        <PageHeader title="audit" description="who ran what across this fleet." />
        {/* EmptyState rather than a line of centred text on a card: it is the
            shape the console's other "there is nothing to show you" panels
            already use, and the lock circle is what makes this one readable at a
            glance as a permission rather than an empty log. Not a live region -
            it is content the operator has navigated to, not an announcement. */}
        <Card className="py-12">
          <EmptyState
            icon={LockIcon}
            title="you do not have access to the audit log"
            hint="the log records colleagues' actions, so it is readable by admins and owners. ask an owner if you need access."
          />
        </Card>
      </div>
    )
  }

  return (
    <div>
      <PageHeader
        title="audit"
        count={total}
        description={
          <>
            who ran what across this fleet, and what came of it. machine-triggered work is
            attributed to the rule that caused it: a schedule, a reactor, a forge webhook.
            append-only and read-only: konfig has no route that edits or deletes an entry, and{' '}
            <code className="text-ui">RETENTION_DAYS</code> prunes it by age.
          </>
        }
        action={
          // The log is not polled (queries.ts says why: a list that reorders
          // itself under a reader mid-review is worse than one that needs a
          // refresh), so this is the only way to ask again - and without it the
          // "offers a refresh instead" that decision rests on was not true.
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-busy={isFetching}
          >
            {/* The label does not change to an in-flight verb, unlike the
                source page's sync button: the toolbar below already carries the
                one role=status marker for this surface, and two different words
                for the same fetch in one viewport is the noise §2 is about. The
                spinner and the disabled state are the visual half. */}
            <RefreshCw aria-hidden className={isFetching ? 'animate-spin' : ''} />
            refresh
          </Button>
        }
      />

      {/* ListSearch rather than a hand-rolled bar: the bespoke one sat 4px
          tighter than every other filtered list in the console and had nowhere
          to type an actor or a target. */}
      <ListSearch value={search} onChange={setSearch} placeholder="search this page">
        {/* w-full below sm: these are direct children of ListSearch's
            flex-col-to-flex-row bar, so at 375px a fixed w-52 left the two
            filters at two different widths in a stack. */}
        <Select value={filter.action} onValueChange={changeAction}>
          <SelectTrigger className="h-8 w-full sm:w-52" aria-label="filter by action">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">all actions</SelectItem>
            {AUDIT_ACTIONS.map((a) => (
              <SelectItem key={a} value={a}>
                {a}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={filter.window} onValueChange={(v) => changeWindow(v as AuditWindow)}>
          <SelectTrigger className="h-8 w-full sm:w-44" aria-label="filter by time">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {AUDIT_WINDOWS.map((w) => (
              <SelectItem key={w.value} value={w.value}>
                {w.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {/* role=status: a refetch that is otherwise silent, so the change of
            rows under the cursor is announced rather than only seen. Nothing
            polls this page, so it fires on a page turn, a filter change or the
            refresh button - each one something the operator just asked for -
            rather than on a timer.
            `&& !isPending` so it does not double up with the first-load
            skeleton, which carries its own announcement. The node stays mounted
            and its text changes: a live region inserted with its text already
            in it is not reliably announced. */}
        <span role="status" className={cn(subtextClass, 'sm:ml-auto')}>
          {isFetching && !isPending && (
            <>
              <span aria-hidden>loading…</span>
              {/* "loading" alone, read out of context, does not say what is
                  loading or that anything already on screen is stale. */}
              <span className="sr-only">loading audit entries</span>
            </>
          )}
        </span>
      </ListSearch>

      {/* The stale page is dimmed rather than replaced. It is the same
          distinction the pager's `busy` makes: "page 2 is loading" must not look
          like "page 2 is empty", and the reading an operator is mid-way through
          must not move under them to say so. */}
      <ListCard className={cn(isPlaceholderData && 'opacity-60 transition-opacity')}>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>action</TableHead>
              <TableHead>actor</TableHead>
              <TableHead>target</TableHead>
              <TableHead>detail</TableHead>
              <TableHead>outcome</TableHead>
              <TableHead>when</TableHead>
            </TableRow>
          </TableHeader>
          {/* ListBody is the <tbody> and resolves the five states in the one
              order that reads correctly (pending, error, no-matches, empty,
              rows), so the branch cannot be re-typed wrong here. This page is
              the one where its two nouns differ: the error sentence names "the
              audit log", the search and loading sentences name "entries". */}
          <ListBody
            state={audit}
            rows={entries.length}
            filtered={hasFilter}
            colSpan={COLUMNS}
            subject="the audit log"
            label="entries"
            empty={{
              icon: ScrollTextIcon,
              title: 'nothing recorded yet',
              hint: 'a fleet run, a converge, a sync or a denied attempt will appear here.',
            }}
          >
            {entries.map((entry) => {
              const chips = detailChips(entry.detail)
              return (
                // Inert: these rows open nothing, so they do not advertise a
                // hover the way the navigating lists do.
                //
                // No `align-top`, and that is the whole shape of this table
                // now. It used to be needed because the action cell grew to two
                // or three lines whenever an entry carried detail, which left
                // every other cell floating in the middle of a tall row. Every
                // cell is one line, so the rows are all the same height and the
                // default middle alignment is correct.
                <TableRow key={entry.id} className="hover:bg-transparent">
                  {/* The action is a closed set - AUDIT_ACTIONS, ten dotted
                      names, the longest of them `orchestration.run` at 17
                      characters - so it never needs to wrap. This cell used to
                      carry `min-w-72 max-w-sm whitespace-normal` and a
                      `break-words` code element, none of which was about the
                      action: the 18rem floor and the wrapping existed to host
                      the detail chips underneath it.

                      A definite `w-44` rather than plain nowrap, and the
                      adversarial render is what settled it. Uncapped, this
                      column's min-content is the longest action on the page, and
                      under RowFill's `width: 100%` every non-fill column gets
                      exactly its min-content - so one 32-character action took
                      300px and target collapsed to `web-e…`, `/etc/…`,
                      `platf…`. The primary column starving the one an incident
                      review reads is the wrong trade to make silently, and a
                      controlplane newer than this build can write any action it
                      likes. 11rem holds every action konfig records with ~30px
                      to spare, and pins the column so target cannot be starved
                      by one long row. */}
                  <TableCell>
                    <div className="w-44">
                      {/* The tooltip only where it is earned. Every real action
                          fits, so wrapping all of them would put a fifth button
                          and a fifth tab stop in every row of a 25-row page to
                          recover text that is not truncated. Past the threshold
                          the value is cut, and cut data needs its recourse -
                          the same split the events table's status column
                          makes. */}
                      {entry.action.length > ACTION_INLINE ? (
                        <HintTooltip
                          hint={entry.action}
                          underline={false}
                          className="block max-w-full truncate"
                        >
                          <code className="text-ui font-medium">{entry.action}</code>
                        </HintTooltip>
                      ) : (
                        <code className="text-ui font-medium whitespace-nowrap">
                          {entry.action}
                        </code>
                      )}
                    </div>
                  </TableCell>

                  {/* An actor is an address ("levi.van.noort@example.test") or a
                      rule name ("schedule nightly_converge"), either of which
                      can outrun its column. No data-verbatim: a table cell is
                      body text, which index.css deliberately does not
                      lowercase.

                      The cap is a definite width on a child, not a `max-w-*` on
                      the cell, and that distinction is load-bearing. RowFill
                      sets `width: 100%` on the target cell, and CSS auto table
                      layout answers a percentage that large by giving every
                      *other* column its **min-content** width - so a cap on the
                      cell could never bind, and the column rendered at the
                      width of its longest unbreakable run. The previous fix put
                      a `min-w-56` floor here, which held a double-barrelled
                      name on one line but did nothing about the ceiling: a long
                      address still widened the column and took the width from
                      target.

                      A definite `w-48` on the inner div sets this column's
                      min-content to 12rem whatever the text is, so the column
                      is the same width on every page of the log, and the value
                      truncates with the whole of itself on hover - the same
                      treatment target gets one cell over. The same mechanism as
                      the events table's status column, and for the same reason
                      the cap there had to move off the cell. */}
                  <TableCell>
                    <div className="w-48">
                      <HintTooltip
                        hint={actorLabel(entry)}
                        underline={false}
                        className={cn(
                          'block max-w-full truncate',
                          isPerson(entry.actor_kind)
                            ? 'text-foreground'
                            : cn(subtextClass, 'font-mono'),
                        )}
                      >
                        {actorLabel(entry)}
                      </HintTooltip>
                    </div>
                  </TableCell>

                  {/* A target is an agent id or a hostname and is what an
                      incident review scans this column for, so the truncated
                      value keeps the whole of itself on hover.
                      RowFill (one per table, on the most descriptive column)
                      rather than a hand-set max-w: the column absorbs the
                      table's spare width on a 2560px monitor and gives it back
                      at 375px, where a fixed max-w-xs was what made the row
                      wider than the card. */}
                  <RowFill className={cn(subtextClass, 'font-mono')}>
                    {entry.target ? (
                      <HintTooltip
                        hint={entry.target}
                        underline={false}
                        className="block max-w-full truncate"
                      >
                        {entry.target}
                      </HintTooltip>
                    ) : (
                      <span className="text-muted-foreground/50">—</span>
                    )}
                  </RowFill>

                  {/* The structured context, in a column of its own.
                      It used to stack under the action, on the reasoning that
                      the keys differ per action so a column would be empty for
                      most rows. The keys do differ - the controlplane fills
                      `detail` per action, and across the ten actions it writes
                      `job_id`, `function`, `error`, `targets`, `run_id`,
                      `cron`, `steps`, `agents`, `bytes` and more - so a column
                      per key is genuinely impossible. But *a* detail column is
                      not, and the cost of the old arrangement was paid on every
                      row: an entry with two chips was three times the height of
                      an entry with none, so scanning the log meant reading down
                      a ragged column of 50px and 150px rows.

                      One chip, then `+n more`, rather than as many chips as
                      fit. CSS cannot know how many fit, so the alternative was a
                      nowrap strip clipped at the column edge - which cuts the
                      last chip mid-glyph, and a half-rendered value on a
                      compliance surface reads as a rendering fault rather than
                      as "there is more". A count is a deliberate statement, and
                      it is the console's existing idiom for an overflowing list.

                      Nothing is lost to the trade: the hint carries every chip
                      in full, and HintTooltip renders it sr-only as well, so the
                      whole detail map survives both a reader who never hovers
                      and a reader who has tooltips switched off. */}
                  <TableCell>
                    {chips.length === 0 ? (
                      <>
                        {/* Most entries carry no detail at all. A dash says the
                            record is empty; a blank cell reads as a column that
                            failed to render. */}
                        <span aria-hidden className="text-muted-foreground/40">
                          —
                        </span>
                        <span className="sr-only">this entry records no detail</span>
                      </>
                    ) : (
                      <HintTooltip
                        hint={
                          <span className="flex flex-col gap-0.5 font-mono">
                            {chips.map((chip) => (
                              <span key={chip}>{chip}</span>
                            ))}
                          </span>
                        }
                        underline={false}
                        // `block w-72`, and the width has to be here rather than
                        // on a child. HintTooltip is a real `<button>`, and a
                        // button shrink-to-fits its content even at `display:
                        // block` - a form-control quirk that cost five
                        // iterations on the events table's status column, where
                        // the button sized itself to its 330px content and
                        // dragged the whole column out with it.
                        className="block w-56"
                        contentClassName="max-w-sm"
                      >
                        <span className="flex items-center gap-1">
                          {/* `block` and not the badge's own `inline-flex`:
                              `text-overflow: ellipsis` is ignored on a flex
                              container, so a truncating chip has to be a block
                              with inline content. That also puts the muted key
                              and its value in one text flow, which is what
                              makes the key lead the chip - as two flex items
                              `items-center` centred the key against its value
                              instead.

                              `shrink min-w-0` overrides the badge base's
                              `shrink-0` so the count keeps its room, and
                              `justify-start` is needed because the pill shape
                              centres its content: centred, an over-long line is
                              cut at *both* ends rather than ellipsised at the
                              right one. */}
                          <Badge
                            variant="outline"
                            data-verbatim
                            className="block min-w-0 shrink justify-start truncate"
                          >
                            <span className="text-muted-foreground">{chipKey(chips[0])}</span>
                            {chipValue(chips[0])}
                          </Badge>
                          {chips.length > 1 && (
                            <span className={cn(subtextClass, 'shrink-0 whitespace-nowrap')}>
                              +{chips.length - 1} more
                            </span>
                          )}
                        </span>
                      </HintTooltip>
                    )}
                  </TableCell>

                  <TableCell>
                    {/* data-verbatim for the same reason as the chips: the badge
                        is lowercased chrome and the word inside it is the
                        controlplane's verdict. Today's three outcomes are
                        lowercase already, but an outcome this build has never
                        heard of arrives as itself and is rendered as itself -
                        which is the whole point of the outline variant
                        auditOutcomeVariant answers with. */}
                    <Badge variant={auditOutcomeVariant(entry.outcome)} data-verbatim>
                      {entry.outcome}
                    </Badge>
                  </TableCell>

                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    <DateTooltip date={entry.created_at} />
                  </TableCell>
                </TableRow>
              )
            })}
          </ListBody>
        </Table>
      </ListCard>

      {/* busy, not a spinner in place of the range: the pager keeps saying which
          page of how many while the next one is on its way. */}
      <Pagination
        page={filter.page}
        limit={LIMIT}
        total={total}
        onPageChange={goToPage}
        busy={isPlaceholderData}
      />
    </div>
  )
}
