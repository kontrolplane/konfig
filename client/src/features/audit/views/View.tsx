import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw, ScrollTextIcon } from 'lucide-react'
import { isManager, type AuditEntry } from '@/lib/api/types'
import { auditQuery } from '@/features/audit/queries'
import { auditRoute } from '@/features/audit/routes'
import { userQuery } from '@/features/account/queries'
import {
  AUDIT_ACTIONS,
  AUDIT_WINDOWS,
  actorLabel,
  detailChips,
  isPerson,
  outcomeVariant,
  structuredDetailKeys,
  targetsAnAgent,
  windowSince,
  type AuditWindow,
} from '@/features/audit/audit'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { PageHeader } from '@/components/PageHeader'
import { Pagination } from '@/components/Pagination'
import { PayloadView } from '@/components/PayloadView'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowChevron,
} from '@/components/List'
import { labelClass } from '@/components/typography'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// action, actor, target, outcome, when, and the chevron that says the row opens
// something.
const COLUMNS = 6
// The same page length the jobs list uses: two paginated read-only logs that
// disagree on how many rows a page holds make the pager read as a different
// control on each.
const LIMIT = 25

// The whole record, for a row whose chips could not carry it.
//
// The same shape the event tail's dialog uses - header, then the structured
// payload through PayloadView - because these are the console's two long
// timestamped logs and an operator should not have to learn two ways to open one
// row. `detail` is a free-form map, which is exactly what PayloadView exists to
// render without a schema.
function EntryDetail({ entry }: { entry: AuditEntry }) {
  return (
    <>
      <DialogHeader className="gap-2">
        {/* Wraps rather than pushing the dialog wide: a target is a hostname and
            can be longer than the title line on a narrow window. */}
        <DialogTitle className="flex flex-wrap items-center gap-2">
          <code className="text-sm">{entry.action}</code>
          <Badge variant={outcomeVariant(entry.outcome)}>{entry.outcome}</Badge>
        </DialogTitle>
        <DialogDescription>
          <code className="break-all text-ui">{entry.id}</code> &middot;{' '}
          <DateTooltip date={entry.created_at} />
        </DialogDescription>
      </DialogHeader>

      <div className="mt-2 grid items-start gap-5 md:grid-cols-2 md:gap-8">
        <div className="space-y-2.5">
          <h3 className={labelClass}>who and what</h3>
          <dl className="space-y-2 rounded-lg border border-border bg-muted/40 p-4 text-ui">
            <div className="flex gap-2">
              <dt className="w-20 shrink-0 text-muted-foreground">actor</dt>
              <dd className="break-all">{actorLabel(entry)}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-20 shrink-0 text-muted-foreground">target</dt>
              <dd className="break-all font-mono">
                {entry.target ?? <span className="text-muted-foreground/50">—</span>}
              </dd>
            </div>
          </dl>
        </div>

        <div className="space-y-2.5">
          <h3 className={labelClass}>detail</h3>
          {/* The chips in the row render scalars only; this is where the nested
              structures they skip - a selector, a counts map - survive. */}
          <PayloadView payload={entry.detail} className="max-h-112" />
        </div>
      </div>
    </>
  )
}

// The route is manager-gated on the controlplane, which would answer 403; the
// page says so itself rather than rendering an empty table over an error, the
// same way the converge button is hidden for a member rather than shown and
// failing.
//
// The filter is the URL, like the fleet list and the event tail. All four of
// these lived in useState, so "every secrets.reveal in the last 24 hours" - the
// single most linkable thing this page produces - had the same address as the
// unfiltered log.
export function View() {
  const search = auditRoute.useSearch()
  const navigate = useNavigate({ from: '/access/audit' })

  const action = search.action ?? 'all'
  const window = search.since ?? 'all'
  // 1-indexed in the URL, 0-indexed everywhere below: the pager is a human
  // control and "page=0" in a link a colleague is reading is a bug report.
  const page = (search.page ?? 1) - 1

  const [searchInput, setSearchInput] = useState(search.q ?? '')
  const query = useDebouncedValue(searchInput.trim(), 300).toLowerCase()

  // The URL owns the filter, so the box follows history rather than only feeding
  // it. Without this the binding is one-way and Back cannot clear a search - the
  // effect below would see the input disagree with the URL history had just
  // changed and push the old value straight back.
  useEffect(() => {
    const fromUrl = search.q ?? ''
    setSearchInput((current) => (current.trim() === fromUrl ? current : fromUrl))
  }, [search.q])

  useEffect(() => {
    const fromUrl = search.q ?? ''
    if (query === fromUrl.toLowerCase() && searchInput.trim() === fromUrl) return
    // Only push what the box currently holds: a debounced value that has not
    // caught up with the input is stale by definition.
    if (query !== searchInput.trim().toLowerCase()) return
    navigate({
      search: (previous) => ({ ...previous, q: searchInput.trim() || undefined, page: undefined }),
      replace: true,
    })
  }, [query, searchInput, search.q, navigate])

  const { data: user } = useQuery(userQuery())
  const allowed = user ? isManager(user.role) : true

  // Memoised on top of windowSince's own flooring. The flooring is what makes
  // the string safe to build during a render at all (it used to move every
  // millisecond, so every window but "all time" put the page into a refetch
  // loop); pinning it to the selected window on top of that means the boundary
  // does not even roll over mid-review, which is the right call for a log whose
  // whole promise is that it holds still while it is being read.
  const since = useMemo(() => windowSince(window), [window])

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    ...auditQuery({
      action: action === 'all' ? undefined : action,
      since,
      limit: LIMIT,
      offset: page * LIMIT,
    }),
    enabled: allowed,
  })

  const fetched = data?.entries ?? []
  const total = data?.total ?? 0

  // The action and window filters are answered by the controlplane; the free-text
  // box narrows the page in hand. This is the one log with an actor and a target
  // column, and those are exactly what an incident review types a name into,
  // which is why it is worth having even scoped to the current page.
  //
  // "Scoped to the current page" is the part the page has to say out loud, and
  // the pager below is suppressed while a term is typed - see the note there.
  const entries =
    query === ''
      ? fetched
      : fetched.filter(
          (entry) =>
            entry.action.toLowerCase().includes(query) ||
            actorLabel(entry).toLowerCase().includes(query) ||
            (entry.target ?? '').toLowerCase().includes(query),
        )

  const hasFilter = query !== '' || action !== 'all' || window !== 'all'

  // The open entry is an id in the URL rather than a held object, so a specific
  // record is a link. It resolves against the page in hand: a link to an entry
  // that is not on this page of this filter opens the log with no dialog rather
  // than an empty one, which is the honest outcome while the controlplane has no
  // route that fetches a single entry.
  const selected = search.entry ? (fetched.find((e) => e.id === search.entry) ?? null) : null
  const openEntry = (entry: AuditEntry | null) =>
    navigate({ search: (previous) => ({ ...previous, entry: entry?.id }) })

  // Both filters reset to the first page: staying on page 4 of an unfiltered log
  // after narrowing to one action lands on an empty page that reads as "nothing
  // happened" rather than "you are past the end".
  const changeAction = (value: string) =>
    navigate({
      search: (previous) => ({
        ...previous,
        action: value === 'all' ? undefined : value,
        page: undefined,
      }),
    })
  const changeWindow = (value: AuditWindow) =>
    navigate({
      search: (previous) => ({
        ...previous,
        since: value === 'all' ? undefined : value,
        page: undefined,
      }),
    })
  const changePage = (next: number) =>
    navigate({ search: (previous) => ({ ...previous, page: next === 0 ? undefined : next + 1 }) })

  // The row's real control is the action cell's button, the same split RowLink
  // makes: the keyboard and screen-reader path is that button and the row click
  // is a mouse convenience. A click that landed on a control of its own - the
  // target link, a chip's hint trigger - is left to it.
  function openFromRow(clicked: MouseEvent<HTMLTableRowElement>, entry: AuditEntry) {
    if (clicked.metaKey || clicked.ctrlKey || clicked.shiftKey || clicked.altKey) return
    if (clicked.target instanceof HTMLElement) {
      const control = clicked.target.closest('a,button')
      if (control && !control.hasAttribute('data-hint-passthrough')) return
    }
    openEntry(entry)
  }

  if (!allowed) {
    return (
      <div>
        <PageHeader title="audit" description="who ran what across this fleet." />
        <Card className="py-10 text-center text-sm text-muted-foreground">
          the audit log records colleagues' actions, so it is readable by admins and owners. ask an
          owner if you need access.
        </Card>
      </div>
    )
  }

  return (
    <div>
      {/* The count is what is on screen, not what exists. It was the server's
          total across every page, sitting above at most 25 client-filtered rows
          - so a search matching three of them left a pill reading 340 above
          three lines. The total moves into the description, where it is context
          for the number rather than a claim about the page, in the same
          "{n} of {m} shown" phrasing the fleet list uses. */}
      <PageHeader
        title="audit"
        count={entries.length}
        description={
          <>
            {hasFilter && `${entries.length} of ${total} shown. `}
            who ran what across this fleet, and what came of it. machine-triggered work is
            attributed to the rule that caused it: a schedule, a reactor, a forge webhook.
            append-only and read-only: konfig has no route that edits or deletes an entry, and{' '}
            <code className="text-ui">RETENTION_DAYS</code> prunes it by age.
          </>
        }
        action={
          // The log deliberately does not poll and no longer refetches on focus
          // (see queries.ts), which only works as a promise if there is a way to
          // ask for fresh rows deliberately. There was none - the page's whole
          // vocabulary for fetching was a `loading…` span.
          <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw aria-hidden className={isFetching ? 'animate-spin' : undefined} />
            refresh
          </Button>
        }
      />

      {/* ListSearch rather than a hand-rolled bar: the bespoke one sat 4px
          tighter than every other filtered list in the console and had nowhere
          to type an actor or a target. */}
      <ListSearch
        value={searchInput}
        onChange={setSearchInput}
        placeholder="search this page of the log"
      >
        <Select value={action} onValueChange={changeAction}>
          <SelectTrigger className="h-8 w-52" aria-label="filter by action">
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

        <Select value={window} onValueChange={(v) => changeWindow(v as AuditWindow)}>
          <SelectTrigger className="h-8 w-44" aria-label="filter by time">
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
            rows under the cursor is announced rather than only seen. */}
        {isFetching && (
          <span role="status" className="text-ui text-muted-foreground">
            loading…
          </span>
        )}
      </ListSearch>

      {hasFilter && (
        <div className="mb-3">
          {/* Three filters can be on at once, and clearing them by hand meant
              resetting three controls. A Button rather than a bare `<button>`
              with hand-written underline classes, for the reason the fleet list
              wrote down: the raw one had no focus ring, so the only way back out
              of a filter was unreachable by keyboard. */}
          <Button
            variant="link"
            size="xs"
            className="px-0"
            onClick={() => {
              setSearchInput('')
              navigate({ search: {} })
            }}
          >
            clear filters
          </Button>
        </div>
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>action</TableHead>
              <TableHead>actor</TableHead>
              <TableHead>target</TableHead>
              <TableHead>outcome</TableHead>
              <TableHead>when</TableHead>
              {/* The chevron column is an affordance, not data, so it stays out
                  of the header row a screen reader announces. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {!isLoading && isError && <ListError colSpan={COLUMNS} subject="the audit log" />}

            {/* A filter that excluded everything is not an empty log: the
                first-run state tells an operator what puts rows here, which is
                the wrong answer when the rows exist and are being hidden. */}
            {!isLoading && !isError && entries.length === 0 && hasFilter && (
              <ListNoMatches colSpan={COLUMNS} label="entries" />
            )}

            {!isLoading && !isError && entries.length === 0 && !hasFilter && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={ScrollTextIcon}
                title="nothing recorded yet"
                hint="a fleet run, a converge, a sync or a denied attempt will appear here."
              />
            )}

            {entries.map((entry) => {
              const chips = detailChips(entry.detail)
              const dropped = structuredDetailKeys(entry.detail)
              return (
                <TableRow
                  key={entry.id}
                  className="group cursor-pointer"
                  onClick={(clicked) => openFromRow(clicked, entry)}
                >
                  <TableCell className="align-top">
                    {/* The action name is the row's real control, the same split
                        RowName makes on every navigating list: a button rather
                        than a badge, so the column still reads as the plain
                        action code it always did. */}
                    <button
                      type="button"
                      onClick={() => openEntry(entry)}
                      className="focus-ring rounded-sm text-left underline-offset-4 hover:underline"
                      aria-label={`open the ${entry.action} entry from ${new Date(entry.created_at).toLocaleString()}`}
                    >
                      <code className="text-ui font-medium">{entry.action}</code>
                    </button>
                    {/* The structured context sits under the action rather than in
                        a column of its own: the keys differ per action, so a column
                        would be empty for most rows. */}
                    {(chips.length > 0 || dropped.length > 0) && (
                      <div className="mt-1 flex max-w-md flex-wrap gap-1">
                        {chips.map((chip) => (
                          // index.css already gives every badge --font-mono, so
                          // the only real override here was the weight, and that
                          // fought the primitive's font-medium.
                          //
                          // data-verbatim because a chip is `key=value` straight
                          // from the controlplane - a profile name, a selector, a
                          // role - and the badge lowercasing rule is about the
                          // console's own chrome. `Role=Database` rendering as
                          // `role=database` is the console misreporting what it
                          // was told. max-w-64 because a Badge is nowrap and w-fit,
                          // so one long chip sizes this whole column.
                          <Badge
                            key={chip}
                            variant="secondary"
                            data-verbatim
                            className="max-w-64 truncate"
                          >
                            {chip}
                          </Badge>
                        ))}
                        {/* The keys detailChips had to skip, counted rather than
                            vanished: a row whose entire detail is one nested
                            object used to render no chips at all and read as an
                            entry with no context recorded. */}
                        {dropped.length > 0 && (
                          <HintTooltip
                            hint={`${dropped.join(', ')} — open the entry to read ${dropped.length === 1 ? 'it' : 'them'}`}
                            underline={false}
                          >
                            <Badge variant="outline">+{dropped.length} more</Badge>
                          </HintTooltip>
                        )}
                      </div>
                    )}
                  </TableCell>

                  <TableCell className="align-top">
                    <span
                      className={
                        isPerson(entry.actor_kind)
                          ? 'text-foreground'
                          : 'font-mono text-ui text-muted-foreground'
                      }
                    >
                      {actorLabel(entry)}
                    </span>
                  </TableCell>

                  {/* A target is an agent id or a hostname and is what an
                      incident review scans this column for, so the truncated
                      value keeps the whole of itself on hover.
                      Where the action's target genuinely is a machine it is also
                      a link: the row opens a dialog, so without this the only
                      way from "web-07 was converged" to web-07 was retyping its
                      name into the fleet list, with no middle-click and no
                      open-in-new-tab. */}
                  <TableCell className="max-w-xs align-top">
                    {entry.target ? (
                      targetsAnAgent(entry.action) ? (
                        <Link
                          to="/agents/$agentId"
                          params={{ agentId: entry.target }}
                          className="focus-ring block max-w-full truncate rounded-sm font-mono text-ui text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                        >
                          {entry.target}
                        </Link>
                      ) : (
                        <HintTooltip
                          hint={entry.target}
                          underline={false}
                          className="block max-w-full truncate font-mono text-ui text-muted-foreground"
                        >
                          {entry.target}
                        </HintTooltip>
                      )
                    ) : (
                      <span className="text-muted-foreground/50">—</span>
                    )}
                  </TableCell>

                  <TableCell className="align-top">
                    <Badge variant={outcomeVariant(entry.outcome)}>{entry.outcome}</Badge>
                  </TableCell>

                  <TableCell className="align-top whitespace-nowrap text-muted-foreground">
                    <DateTooltip date={entry.created_at} />
                  </TableCell>

                  {/* The same trailing affordance the navigating lists carry:
                      without it nothing said the row opened anything. */}
                  <RowChevron />
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </ListCard>

      {/* The pager and the free-text box disagree about what they are counting,
          so only one of them is on screen at a time.
          The search narrows the 25 rows already fetched; the pager counts every
          row the controlplane holds. Together they read as a search over the
          whole log - "showing 1 to 25 of 340" under three visible rows - and
          paging forward re-applies the term to a different 25, so an incident
          review typing a colleague's email gets a confident empty table on every
          page they happen not to appear on. Until the controlplane takes a query
          param, the honest move is to state the scope instead. */}
      {query === '' ? (
        <Pagination page={page} limit={LIMIT} total={total} onPageChange={changePage} />
      ) : (
        <p className="mt-4 text-sm text-muted-foreground">
          {entries.length} of {fetched.length} on this page match. clear the search to page through
          all {total} entries; narrow by action or time window first to search a smaller log.
        </p>
      )}

      <Dialog open={!!selected} onOpenChange={(open) => !open && openEntry(null)}>
        <DialogContent className="sm:max-w-3xl">
          {selected && <EntryDetail entry={selected} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}
