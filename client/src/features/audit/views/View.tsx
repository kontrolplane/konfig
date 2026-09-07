import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ScrollTextIcon } from 'lucide-react'
import { isManager } from '@/lib/api/types'
import { auditQuery } from '@/features/audit/queries'
import { userQuery } from '@/features/account/queries'
import {
  AUDIT_ACTIONS,
  AUDIT_WINDOWS,
  actorLabel,
  detailChips,
  isPerson,
  outcomeVariant,
  windowSince,
  type AuditWindow,
} from '@/features/audit/audit'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { PageHeader } from '@/components/PageHeader'
import { Pagination } from '@/components/Pagination'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
} from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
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

const COLUMNS = 5
// The same page length the jobs list uses: two paginated read-only logs that
// disagree on how many rows a page holds make the pager read as a different
// control on each.
const LIMIT = 25

// The route is manager-gated on the controlplane, which would answer 403; the
// page says so itself rather than rendering an empty table over an error, the
// same way the converge button is hidden for a member rather than shown and
// failing.
export function View() {
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState('')
  const [action, setAction] = useState<string>('all')
  const [window, setWindow] = useState<AuditWindow>('all')

  const { data: user } = useQuery(userQuery())
  const allowed = user ? isManager(user.role) : true

  const { data, isLoading, isError, isFetching } = useQuery({
    ...auditQuery({
      action: action === 'all' ? undefined : action,
      since: windowSince(window),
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

  const hasFilter = query !== '' || action !== 'all' || window !== 'all'

  // Both filters reset to the first page: staying on page 4 of an unfiltered log
  // after narrowing to one action lands on an empty page that reads as "nothing
  // happened" rather than "you are past the end".
  const changeAction = (value: string) => {
    setAction(value)
    setPage(0)
  }
  const changeWindow = (value: AuditWindow) => {
    setWindow(value)
    setPage(0)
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
      />

      {/* ListSearch rather than a hand-rolled bar: the bespoke one sat 4px
          tighter than every other filtered list in the console and had nowhere
          to type an actor or a target. */}
      <ListSearch value={search} onChange={setSearch} placeholder="search this page">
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

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>action</TableHead>
              <TableHead>actor</TableHead>
              <TableHead>target</TableHead>
              <TableHead>outcome</TableHead>
              <TableHead>when</TableHead>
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
              return (
                // Inert: these rows open nothing, so they do not advertise a
                // hover the way the navigating lists do.
                <TableRow key={entry.id} className="hover:bg-transparent">
                  <TableCell className="align-top">
                    <code className="text-ui font-medium">{entry.action}</code>
                    {/* The structured context sits under the action rather than in
                        a column of its own: the keys differ per action, so a column
                        would be empty for most rows. */}
                    {chips.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {chips.map((chip) => (
                          // index.css already gives every badge --font-mono, so
                          // the only real override here was the weight, and that
                          // fought the primitive's font-medium.
                          <Badge key={chip} variant="secondary">
                            {chip}
                          </Badge>
                        ))}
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
                      value keeps the whole of itself on hover. */}
                  <TableCell className="max-w-xs align-top">
                    {entry.target ? (
                      <HintTooltip
                        hint={entry.target}
                        underline={false}
                        className="block max-w-full truncate font-mono text-ui text-muted-foreground"
                      >
                        {entry.target}
                      </HintTooltip>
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
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </ListCard>

      <Pagination page={page} limit={LIMIT} total={total} onPageChange={setPage} />
    </div>
  )
}
