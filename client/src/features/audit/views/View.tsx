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
import { PageHeader } from '@/components/PageHeader'
import { Pagination } from '@/components/Pagination'
import { ListCard, ListEmpty, ListLoading } from '@/components/List'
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
const LIMIT = 50

export function View() {
  const [page, setPage] = useState(0)
  const [action, setAction] = useState<string>('all')
  const [window, setWindow] = useState<AuditWindow>('all')

  const { data: user } = useQuery(userQuery())
  // The route is manager-gated on the controlplane, which would answer 403; the
  // page says so itself rather than rendering an empty table over an error, the
  // same way the converge button is hidden for a member rather than shown and
  // failing.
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

  const entries = data?.entries ?? []
  const total = data?.total ?? 0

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
            <code className="text-xs">RETENTION_DAYS</code> prunes it by age.
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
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

        {isFetching && <span className="text-xs text-muted-foreground">loading…</span>}
      </div>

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

            {isError && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={COLUMNS}
                  className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
                >
                  the audit log could not be loaded; the request to the controlplane failed.
                </TableCell>
              </TableRow>
            )}

            {!isLoading && !isError && entries.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={ScrollTextIcon}
                title={
                  action === 'all' && window === 'all' ? 'nothing recorded yet' : 'nothing matches'
                }
                hint={
                  action === 'all' && window === 'all'
                    ? 'a fleet run, a converge, a sync or a denied attempt will appear here.'
                    : 'widen the action or the time window.'
                }
              />
            )}

            {entries.map((entry) => {
              const chips = detailChips(entry.detail)
              return (
                <TableRow key={entry.id} className="hover:bg-muted/30">
                  <TableCell className="align-top">
                    <code className="text-xs font-medium">{entry.action}</code>
                    {/* The structured context sits under the action rather than in
                        a column of its own: the keys differ per action, so a column
                        would be empty for most rows. */}
                    {chips.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {chips.map((chip) => (
                          <Badge key={chip} variant="secondary" className="font-mono font-normal">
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
                          : 'font-mono text-xs text-muted-foreground'
                      }
                    >
                      {actorLabel(entry)}
                    </span>
                  </TableCell>

                  <TableCell className="max-w-xs align-top">
                    {entry.target ? (
                      <span className="block truncate font-mono text-xs text-muted-foreground">
                        {entry.target}
                      </span>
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
