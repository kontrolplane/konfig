import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ChevronRight,
  CircleHelpIcon,
  DownloadIcon,
  PackageIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
} from 'lucide-react'

import { agentsQuery } from '@/features/agents/queries'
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
import { Vulnerabilities } from '../components/Vulnerabilities'
import { DateTooltip } from '@/components/DateTooltip'
import { PageHeader } from '@/components/PageHeader'
import { Stat } from '@/components/Stat'
import { StatusDot } from '@/components/StatusBadge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'

// The patch page reads facts and nothing else. There is no patch API, on
// purpose: the agent reports `pending_updates`, `security_updates` and
// `reboot_required` as facts, which is what lets every selector konfig already
// has target them - "converge the hosts with security updates" is
// `--fact security_updates!=0`. This view is the reading of those facts, and the
// arithmetic behind it lives in ../posture so it can be tested without a DOM.

// How each state reads. `unknown` is deliberately not styled as an alarm and
// deliberately not styled as fine: a host that reported nothing has not told
// anybody it is patched, and the page's whole worth is being able to say a fleet
// is clean without lying about the hosts that never answered.
const STATE_LABEL: Record<PatchState, string> = {
  security: 'security updates',
  reboot: 'reboot pending',
  pending: 'updates pending',
  clean: 'up to date',
  unknown: 'not reported',
}

const STATE_CLASS: Record<PatchState, string> = {
  security: 'bg-destructive/10 text-destructive',
  reboot: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  pending: 'bg-muted text-muted-foreground',
  clean: 'bg-muted text-muted-foreground',
  unknown: 'bg-muted text-muted-foreground italic',
}

function StateBadge({ state }: { state: PatchState }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATE_CLASS[state]}`}>
      {STATE_LABEL[state]}
    </span>
  )
}

// A count that was never reported renders as an em dash, not a zero. The same
// rule the CSV follows and for the same reason: a zero here is the console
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
  return (
    <Link
      to="/agents/$agentId"
      params={{ agentId: row.id }}
      className="group block outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-3 last:border-b-0 hover:bg-muted/30">
        <StatusDot status={row.status} />
        <span className="min-w-0 truncate font-medium">{row.name}</span>
        <StateBadge state={rowState(row)} />

        <div className="ml-auto flex shrink-0 items-center gap-4 text-sm tabular-nums">
          <span className="w-16 text-right" title="pending updates">
            <Count value={row.pending} />
          </span>
          <span className="w-16 text-right" title="security updates">
            <Count value={row.security} alert />
          </span>
          <span className="w-20 text-right text-xs text-muted-foreground">
            last seen <DateTooltip date={row.lastSeen} />
          </span>
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground/40 transition group-hover:translate-x-0.5 group-hover:text-muted-foreground"
          />
        </div>
      </div>
    </Link>
  )
}

// The column headings, stated once above the list so the two bare numbers on
// every row are not two bare numbers.
function ColumnHeadings() {
  return (
    <div className="flex items-center gap-x-3 border-b bg-muted/40 px-4 py-2 text-[11px] uppercase tracking-wider text-muted-foreground">
      <span>host</span>
      <div className="ml-auto flex shrink-0 items-center gap-4">
        <span className="w-16 text-right">pending</span>
        <span className="w-16 text-right">security</span>
        <span className="w-20 text-right">last seen</span>
        <span className="size-4" aria-hidden />
      </div>
    </div>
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

      <Card className="mb-4 grid gap-px overflow-hidden bg-border p-0 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="security updates"
          value={counts.security}
          sub={`${counts.securityPackages} package(s) across the fleet`}
          icon={<ShieldAlertIcon className="size-4" />}
          alert={counts.security > 0}
          loading={isLoading}
        />
        <Stat
          label="updates pending"
          value={counts.pending}
          sub={`${counts.pendingPackages} package(s) across the fleet`}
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
      </Card>

      {facts.length > 0 && (
        <div className="mb-3 flex items-center gap-2">
          <span className="text-xs text-muted-foreground">group by</span>
          <Select
            value={groupBy || 'none'}
            onValueChange={(v) => setGroupBy(v === 'none' ? '' : v)}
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

      {/* Advisories above the host table: "what is known against us" is the
          question somebody arrives with, and "which hosts are behind" is the one
          they work through afterwards. */}
      <Vulnerabilities />

      {isLoading && (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-14 rounded-xl" />
          ))}
        </div>
      )}

      {/* An unreachable control plane must not render as a patched fleet, which
          is what an empty table would read as here. */}
      {isError && (
        <Card className="py-10 text-center text-sm text-muted-foreground">
          could not load the fleet. the request to the control plane failed, so this is not a
          statement about anybody&rsquo;s patch level.
        </Card>
      )}

      {!isLoading && !isError && rows.length === 0 && (
        <Card className="py-10 text-center text-sm text-muted-foreground">
          no agents are registered, so there is no posture to report.
        </Card>
      )}

      {!isLoading &&
        !isError &&
        groups.map((group) => (
          <div key={group.key || 'all'} className="mb-4">
            {group.key && (
              <div className="mb-1.5 flex items-baseline gap-2">
                <h2 className="text-sm font-medium">{group.key}</h2>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {group.totals.hosts} host(s)
                  {group.totals.security > 0 && `, ${group.totals.security} with security updates`}
                </span>
              </div>
            )}
            <Card className="overflow-hidden p-0">
              <ColumnHeadings />
              {group.rows.map((row) => (
                <HostRow key={row.id} row={row} />
              ))}
            </Card>
          </div>
        ))}
    </div>
  )
}
