import { useMemo, useState } from 'react'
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
import { PatchBadge } from '../components/PatchBadge'
import { Vulnerabilities } from '../components/Vulnerabilities'
import { usePatchFeature } from '../enabled'
import { groupRows, groupableFacts, toCSV, toRow, totals, type PatchRow } from '../posture'
import { DateTooltip } from '@/components/DateTooltip'
import {
  ListCard,
  ListEmpty,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { NotFound } from '@/pages/NotFound'
import { PageHeader } from '@/components/PageHeader'
import { FleetFlow } from '@/components/FleetFlow'
import { Stat, StatBand } from '@/components/Stat'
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

// Named once so the header, the rows, and every colSpan agree about the width of
// the table. Off-by-one here is an empty state that does not span its own table.
const COLUMNS = 7

// A count that was never reported renders as an em dash, not a zero. The same
// rule the CSV export follows and for the same reason: a zero here is the console
// vouching for a host on nobody's behalf.
//
// The dash says so out loud rather than through a `title` on a bare span: a
// `title` is not reliably announced and the span was not focusable, so on the one
// page whose whole thesis is "not reported is not clean" the cell carrying that
// distinction was silent to a screen reader. HintTooltip renders a real button
// and keeps the meaning as sr-only text even for a reader who turned tooltips off.
function Count({ value, alert }: { value: number | null; alert?: boolean }) {
  if (value === null) {
    return (
      <HintTooltip
        hint="not reported: this host does not report the fact"
        underline={false}
        className="text-muted-foreground/60"
      >
        —
      </HintTooltip>
    )
  }
  return (
    <span className={alert && value > 0 ? 'font-medium text-destructive' : undefined}>{value}</span>
  )
}

function HostRow({ row }: { row: PatchRow }) {
  return (
    <RowLink to="/agents/$agentId" params={{ agentId: row.id }}>
      <TableCell className="w-8 pr-0">
        <StatusDot status={row.status} />
      </TableCell>
      <RowName to="/agents/$agentId" params={{ agentId: row.id }}>
        {row.name}
      </RowName>
      <RowFill>
        <PatchBadge row={row} />
      </RowFill>
      <TableCell className="text-right tabular-nums">
        <Count value={row.pending} />
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <Count value={row.security} alert />
      </TableCell>
      <TableCell className="whitespace-nowrap text-right text-ui text-muted-foreground">
        <DateTooltip date={row.lastSeen} />
      </TableCell>
      <RowChevron />
    </RowLink>
  )
}

function HostTable({
  rows,
  loading,
  // Whether a search is narrowing the table. It decides which of the two empty
  // readings applies: "your search excluded everything" is a different fact from
  // "no agent has enrolled", and only the second says anything about the fleet.
  filtered,
}: {
  rows: PatchRow[]
  loading: boolean
  filtered: boolean
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow className="border-b border-border hover:bg-transparent">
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
        {!loading && rows.length === 0 && filtered && (
          <ListNoMatches colSpan={COLUMNS} label="hosts" />
        )}
        {!loading && rows.length === 0 && !filtered && (
          <ListEmpty
            colSpan={COLUMNS}
            icon={ShieldCheckIcon}
            title="no agents are registered"
            hint="an agent reports its patch posture on its heartbeat once KONFIG_PATCH_FACTS_ENABLED is set on it, so this fills in as the fleet enrols."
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

// The route stays in the tree - it is assembled statically, so it has to - and
// the gate lives here instead. Nothing at all until the answer arrives: a page
// that renders "not found" first and the fleet a moment later teaches the
// reader to distrust both.
export function View() {
  const { data, isLoading, isError } = useQuery(agentsQuery())
  const [groupBy, setGroupBy] = useState('')
  const [search, setSearch] = useState('')
  const patch = usePatchFeature()

  const rows = useMemo(() => (data ?? []).map(toRow), [data])
  const counts = useMemo(() => totals(rows), [rows])
  const facts = useMemo(() => groupableFacts(rows), [rows])

  // The search narrows the table only. The stat band and the header count stay
  // fleet-wide: they are the fleet's posture, and a band that dropped to zero
  // because somebody typed a hostname would be the same lie as the one a failed
  // fetch used to tell.
  const wanted = search.trim().toLowerCase()
  const visible = useMemo(
    () => (wanted ? rows.filter((row) => row.name.toLowerCase().includes(wanted)) : rows),
    [rows, wanted],
  )
  const groups = useMemo(() => groupRows(visible, groupBy), [visible, groupBy])

  // On a failed fetch `data` is undefined, so `rows` is empty and `totals([])` is
  // zeros the whole way across - a band reading "security updates 0 / not
  // reported 0" sitting directly above a card that says this is not a statement
  // about anybody's patch level. An em dash is the only honest value, the same
  // one an unreported cell uses and for the same reason.
  const stat = (value: number) => (isError ? '—' : value)

  if (!patch.resolved) return null
  if (!patch.enabled) return <NotFound />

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

      <FleetFlow subject="patch" className="mb-6" />

      <div className="mb-4">
        <StatBand cols="grid-cols-2 sm:grid-cols-4">
          {/* The tile counts *hosts*; the sub counts the updates waiting on them,
              which is a sum across hosts and not a number of distinct packages -
              "8 packages across the fleet" read as the latter and was wrong. It is
              dropped at zero, where it says nothing the headline has not. */}
          <Stat
            label="security updates"
            value={stat(counts.security)}
            sub={
              !isError && counts.securityPackages > 0
                ? `${counts.securityPackages} waiting in total`
                : undefined
            }
            icon={<ShieldAlertIcon className="size-4" />}
            alert={!isError && counts.security > 0}
            loading={isLoading}
          />
          <Stat
            label="updates pending"
            value={stat(counts.pending)}
            sub={
              !isError && counts.pendingPackages > 0
                ? `${counts.pendingPackages} waiting in total`
                : undefined
            }
            icon={<PackageIcon className="size-4" />}
            loading={isLoading}
          />
          <Stat
            label="awaiting reboot"
            value={stat(counts.reboot)}
            sub="a patch applied that is not running yet"
            icon={<RotateCcwIcon className="size-4" />}
            loading={isLoading}
          />
          {/* Its own tile rather than folded into a clean count. A host that
              reported nothing has not said it is patched, and a page that quietly
              counted it as clean would be the one thing this page must not do. */}
          <Stat
            label="not reported"
            value={stat(counts.unknown)}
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
            <span className="text-ui text-muted-foreground">group by</span>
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

      {/* This was the one list page in the console with no search, so finding a
          single host in a fleet-sized table meant the browser's own find. Gated
          on there being rows, like every other list page: a filter over an empty
          table is a control with nothing to do. */}
      {rows.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search hosts by name" />
      )}

      {/* An unreachable control plane must not render as a patched fleet, which
          is what an empty table would read as here. Its own wording rather than
          the shared ListError row: the sentence this page needs is not "we could
          not load hosts" but that none of what is on screen is a claim about
          anybody's patch level. */}
      {isError ? (
        <Card className="py-10 text-center text-sm text-muted-foreground">
          could not load the fleet. the request to the control plane failed, so this is not a
          statement about anybody&rsquo;s patch level.
        </Card>
      ) : (
        // groupRows builds its groups out of the rows it is given, so with a fact
        // selected and no rows it returns nothing - and this map then emitted no
        // skeleton, no table and no message at all, leaving a blank page under the
        // stat band while the fleet loaded. Fall back to the ungrouped shell so the
        // table is always there to say which of loading, empty and no-matches it is.
        (groups.length > 0 ? groups : [{ key: '', rows: [] as PatchRow[], totals: counts }]).map(
          (group) => (
            <div key={group.key || 'all'} className="mb-4">
              {group.key && (
                <div className="mb-1.5 flex items-baseline gap-2">
                  <h3 className="text-sm font-medium">{group.key}</h3>
                  <span className="text-ui tabular-nums text-muted-foreground">
                    {group.totals.hosts} {group.totals.hosts === 1 ? 'host' : 'hosts'}
                    {group.totals.security > 0 &&
                      `, ${group.totals.security} with security updates`}
                  </span>
                </div>
              )}
              <ListCard>
                <HostTable rows={group.rows} loading={isLoading} filtered={wanted !== ''} />
              </ListCard>
            </div>
          ),
        )
      )}
    </div>
  )
}
