import { useMemo, useState, type ComponentProps } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  CircleHelpIcon,
  DownloadIcon,
  PackageIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from 'lucide-react'

import { agentsQuery } from '@/features/agents/queries'
import { Vulnerabilities } from '../components/Vulnerabilities'
import {
  groupRows,
  groupableFacts,
  rowState,
  toCSV,
  toRow,
  totals,
  type PatchRow,
  type PatchState,
} from '../posture'
import { DateTooltip } from '@/components/DateTooltip'
import {
  ListCard,
  ListEmpty,
  ListLoading,
  ListNoMatches,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { PageHeader } from '@/components/PageHeader'
import { Stat, StatBand } from '@/components/Stat'
import { StatusDot } from '@/components/StatusBadge'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// The patch page reads facts and nothing else. There is no patch API, on
// purpose: the agent reports `pending_updates`, `security_updates` and
// `reboot_required` as facts, which is what lets every selector konfig already
// has target them - "converge the hosts with security updates" is
// `--fact security_updates!=0`. This view is the reading of those facts, and the
// arithmetic behind it lives in ../posture so it can be tested without a DOM.

// How each state reads, in the outcome vocabulary the rest of the console uses.
// Through Badge's variants rather than hand-written colours, which is what those
// variants exist for: a call site writing `text-amber-600 dark:text-amber-400`
// gets the dark half subtly wrong and stops matching the pages either side of it.
//
// `unknown` is deliberately neither an alarm nor an all-clear. A host that
// reported nothing has not told anybody it is patched, and this page's whole
// worth is being able to say a fleet is clean without lying about the hosts that
// never answered.
type BadgeVariant = ComponentProps<typeof Badge>['variant']

const STATE: Record<PatchState, { label: string; variant: BadgeVariant }> = {
  security: { label: 'security updates', variant: 'error' },
  reboot: { label: 'reboot pending', variant: 'warning' },
  pending: { label: 'updates pending', variant: 'info' },
  clean: { label: 'up to date', variant: 'success' },
  // Neutral, and neither of the two above: nothing is being claimed about this
  // host either way.
  unknown: { label: 'not reported', variant: 'secondary' },
}

// Named once so the header, the rows, and every colSpan agree about the width of
// the table. Off-by-one here is an empty state that does not span its own table.
const COLUMNS = 7

// A count that was never reported renders as an em dash, not a zero. The same
// rule the CSV export follows and for the same reason: a zero here is the console
// vouching for a host on nobody's behalf.
function Count({ value, alert }: { value: number | null; alert?: boolean }) {
  if (value === null) {
    return (
      <span className="text-muted-foreground/60" title="this host does not report the fact">
        —
      </span>
    )
  }
  return (
    <span className={alert && value > 0 ? 'font-medium text-destructive' : undefined}>{value}</span>
  )
}

function HostRow({ row }: { row: PatchRow }) {
  const state = STATE[rowState(row)]

  return (
    <RowLink to="/agents/$agentId" params={{ agentId: row.id }}>
      <TableCell className="w-8 pr-0">
        <StatusDot status={row.status} />
      </TableCell>
      <RowName to="/agents/$agentId" params={{ agentId: row.id }}>
        {row.name}
      </RowName>
      <RowFill>
        <Badge variant={state.variant}>{state.label}</Badge>
      </RowFill>
      <TableCell className="text-right tabular-nums">
        <Count value={row.pending} />
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <Count value={row.security} alert />
      </TableCell>
      <TableCell className="whitespace-nowrap text-right text-xs text-muted-foreground">
        <DateTooltip date={row.lastSeen} />
      </TableCell>
      <RowChevron />
    </RowLink>
  )
}

function HostTable({
  rows,
  loading,
  grouped,
}: {
  rows: PatchRow[]
  loading: boolean
  grouped: boolean
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="w-8" />
          <TableHead>host</TableHead>
          <TableHead>posture</TableHead>
          <TableHead className="text-right">pending</TableHead>
          <TableHead className="text-right">security</TableHead>
          <TableHead className="text-right">last seen</TableHead>
          <TableHead className="w-10" />
        </TableRow>
      </TableHeader>
      <TableBody>
        {loading && <ListLoading colSpan={COLUMNS} />}
        {!loading && rows.length === 0 && grouped && (
          <ListNoMatches colSpan={COLUMNS} label="hosts" />
        )}
        {!loading && rows.length === 0 && !grouped && (
          <ListEmpty
            colSpan={COLUMNS}
            icon={ShieldCheckIcon}
            title="no agents are registered"
            hint="an agent reports its patch posture on its heartbeat, so this fills in as the fleet enrols."
          />
        )}
        {!loading && rows.map((row) => <HostRow key={row.id} row={row} />)}
      </TableBody>
    </Table>
  )
}

function downloadCSV(rows: PatchRow[]) {
  const blob = new Blob([toCSV(rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'patch-posture.csv'
  link.click()
  URL.revokeObjectURL(url)
}

export function View() {
  const { data, isLoading, isError } = useQuery(agentsQuery())
  const [groupBy, setGroupBy] = useState('')

  const rows = useMemo(() => (data ?? []).map(toRow), [data])
  const counts = useMemo(() => totals(rows), [rows])
  const facts = useMemo(() => groupableFacts(rows), [rows])
  const groups = useMemo(() => groupRows(rows, groupBy), [rows, groupBy])

  return (
    <div>
      <PageHeader
        title="patch posture"
        count={rows.length}
        description={
          <>
            what every host is waiting on, read from the facts its agent already reports. konfig
            never refreshes a package index to answer this: the counts come from the metadata the
            host has. to act on it, converge the hosts that need it —{' '}
            <code>konfig run converge --fact security_updates!=0</code>.
          </>
        }
        action={
          rows.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => downloadCSV(rows)}>
              <DownloadIcon aria-hidden className="size-3.5" />
              export csv
            </Button>
          )
        }
      />

      <div className="mb-4">
        <StatBand cols="grid-cols-2 sm:grid-cols-4">
          {/* The tile counts *hosts*; the sub counts the updates waiting on them,
              which is a sum across hosts and not a number of distinct packages -
              "8 packages across the fleet" read as the latter and was wrong. It is
              dropped at zero, where it says nothing the headline has not. */}
          <Stat
            label="security updates"
            value={counts.security}
            sub={
              counts.securityPackages > 0
                ? `${counts.securityPackages} waiting in total`
                : undefined
            }
            icon={<ShieldAlertIcon className="size-4" />}
            alert={counts.security > 0}
            loading={isLoading}
          />
          <Stat
            label="updates pending"
            value={counts.pending}
            sub={
              counts.pendingPackages > 0 ? `${counts.pendingPackages} waiting in total` : undefined
            }
            icon={<PackageIcon className="size-4" />}
            loading={isLoading}
          />
          <Stat
            label="awaiting reboot"
            value={counts.reboot}
            sub="a patch applied that is not running yet"
            icon={<RotateCcwIcon className="size-4" />}
            loading={isLoading}
          />
          {/* Its own tile rather than folded into a clean count. A host that
              reported nothing has not said it is patched, and a page that quietly
              counted it as clean would be the one thing this page must not do. */}
          <Stat
            label="not reported"
            value={counts.unknown}
            sub="no posture from these hosts, which is not the same as clean"
            icon={<CircleHelpIcon className="size-4" />}
            loading={isLoading}
          />
        </StatBand>
      </div>

      {/* Advisories above the host table: "what is known against us" is the
          question somebody arrives with, and "which hosts are behind" is the one
          they work through afterwards. */}
      <Vulnerabilities />

      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-sm font-medium">hosts</h2>
        {facts.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">group by</span>
            <Select
              value={groupBy || 'none'}
              onValueChange={(value) => setGroupBy(value === 'none' ? '' : value)}
            >
              <SelectTrigger className="h-8 w-44" aria-label="group hosts by a fact">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">nothing</SelectItem>
                {facts.map((fact) => (
                  <SelectItem key={fact} value={fact}>
                    {fact}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      {/* An unreachable control plane must not render as a patched fleet, which
          is what an empty table would read as here. */}
      {isError ? (
        <Card className="py-10 text-center text-sm text-muted-foreground">
          could not load the fleet. the request to the control plane failed, so this is not a
          statement about anybody&rsquo;s patch level.
        </Card>
      ) : (
        groups.map((group) => (
          <div key={group.key || 'all'} className="mb-4">
            {group.key && (
              <div className="mb-1.5 flex items-baseline gap-2">
                <h3 className="text-sm font-medium">{group.key}</h3>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {group.totals.hosts} host(s)
                  {group.totals.security > 0 && `, ${group.totals.security} with security updates`}
                </span>
              </div>
            )}
            <ListCard>
              <HostTable rows={group.rows} loading={isLoading} grouped={groupBy !== ''} />
            </ListCard>
          </div>
        ))
      )}
    </div>
  )
}
