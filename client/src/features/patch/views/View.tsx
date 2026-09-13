import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ChevronsUpDownIcon,
  CircleHelpIcon,
  CopyIcon,
  DownloadIcon,
  PackageIcon,
  RotateCcwIcon,
  ServerCrashIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from 'lucide-react'

import { agentsQuery } from '@/features/agents/queries'
import { PATCH_STATE, PatchBadge } from '../components/PatchBadge'
import { Vulnerabilities } from '../components/Vulnerabilities'
import { usePatchFeature } from '../enabled'
import { vulnerabilitiesQuery } from '../queries'
import {
  groupRows,
  groupableFacts,
  rowState,
  sortHostRows,
  toCSV,
  toRow,
  totals,
  type HostSort,
  type PatchRow,
  type PatchState,
  type SortDirection,
} from '../posture'
import { cn } from '@/lib/utils'
import { DateTooltip } from '@/components/DateTooltip'
import {
  EmptyState,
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

// The command this page prescribes. Named here because it is the page's one
// call to action and it is rendered twice over: once in the description and once
// on the clipboard.
const CONVERGE_COMMAND = 'konfig run converge --fact security_updates!=0'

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

// A command an operator is meant to run, with the clipboard affordance the page
// was asking them to do by hand.
//
// `konfig run converge --fact security_updates!=0` is the one actionable thing
// this page prescribes, and it sat in a bare `code` inside a paragraph - to be
// selected by hand, at the risk of picking up the trailing full stop. CodeBlock
// has the copy affordance but is a whole editor pane, so this is the inline
// equivalent. A real button rather than a click handler on the span: it is a tab
// stop, it carries a label, and it takes the console's focus ring.
function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false)

  return (
    <span className="inline-flex items-baseline gap-1.5">
      <code>{command}</code>
      <button
        type="button"
        aria-label="copy command"
        onClick={() => {
          navigator.clipboard?.writeText(command)
          setCopied(true)
          setTimeout(() => setCopied(false), 1400)
        }}
        className="focus-ring rounded-sm text-muted-foreground transition-colors hover:text-foreground"
      >
        {copied ? (
          <CheckIcon aria-hidden className="size-3.5" />
        ) : (
          <CopyIcon aria-hidden className="size-3.5" />
        )}
        <span className="sr-only">{copied ? 'copied' : 'copy'}</span>
      </button>
    </span>
  )
}

// A column header that sorts.
//
// `pending`, `security` and `last seen` are numeric and temporal columns
// rendered in tabular figures, in a table whose order was fixed - so "which host
// has the most pending updates" and "which host has not checked in longest" were
// both unanswerable without exporting the CSV and opening a spreadsheet.
//
// A plain button rather than `Button variant="ghost"`: preflight gives a button
// `font: inherit`, so this one inherits the header's `label-text` (mono, 2xs,
// muted) from the `th` it sits in, where a sized Button would impose its own
// type scale and make the sortable headers the odd ones out in their own row.
function SortHead({
  column,
  label,
  sort,
  direction,
  onSort,
  align,
}: {
  column: HostSort
  label: string
  sort: HostSort
  direction: SortDirection
  onSort: (column: HostSort) => void
  align?: 'right'
}) {
  const active = sort === column
  const Icon = !active ? ChevronsUpDownIcon : direction === 'asc' ? ChevronUpIcon : ChevronDownIcon

  return (
    <TableHead
      className={align === 'right' ? 'text-right' : undefined}
      aria-sort={active ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className={cn(
          'focus-ring -mx-1 inline-flex items-center gap-1 rounded-sm px-1 py-0.5 transition-colors hover:text-foreground',
          active && 'text-foreground',
        )}
      >
        {label}
        <Icon aria-hidden className={cn('size-3', !active && 'opacity-50')} />
      </button>
    </TableHead>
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
  sort,
  direction,
  onSort,
}: {
  rows: PatchRow[]
  loading: boolean
  filtered: boolean
  sort: HostSort
  direction: SortDirection
  onSort: (column: HostSort) => void
}) {
  const head = { sort, direction, onSort }

  return (
    <Table>
      <TableHeader>
        <TableRow className="border-b border-border hover:bg-transparent">
          <TableHead className="w-8" />
          <TableHead>host</TableHead>
          <SortHead column="posture" label="posture" {...head} />
          <SortHead column="pending" label="pending" align="right" {...head} />
          <SortHead column="security" label="security" align="right" {...head} />
          <SortHead column="lastSeen" label="last seen" align="right" {...head} />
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

// The export, with the two things a programmatic download needs and did not have.
//
// A detached anchor's `click()` does not start a download in Firefox, so the
// button did nothing at all there; and `revokeObjectURL` on the very next line
// can revoke the blob before the browser has read it. Attaching, clicking,
// removing and deferring the revoke is the shape that works everywhere. The
// toast is the other half: a download that silently fails left the operator with
// no signal whatsoever, on the page whose output goes into somebody's evidence.
function downloadCSV(rows: PatchRow[]) {
  const blob = new Blob([toCSV(rows)], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'patch-posture.csv'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
  toast.success('patch-posture.csv exported')
}

// The page a deployment that never opted into advisory lookup lands on.
//
// It used to be `NotFound`, whose copy is "the page you're looking for doesn't
// exist or has moved" and "a link to a config object that has since been removed
// from the git source lands here too". Both sentences are false here and both
// send the operator hunting for the wrong fault - a mistyped URL, a deleted
// object - when the answer is one environment variable on the controlplane, and
// the report was already carrying it (`error: "advisory lookup is not
// configured"`) only to have it discarded.
function PatchDisabled({ error }: { error?: string }) {
  return (
    <div>
      <PageHeader
        title="patch posture"
        description="what every host is waiting on, read from the facts its agent already reports - and what advisory data says about the packages they hold."
      />
      <Card className="py-12">
        <EmptyState
          icon={ShieldOffIcon}
          title="advisory lookup is not enabled"
          hint={
            <>
              this controlplane has not set <code>KONFIG_ADVISORIES_ENABLED=true</code>, so the
              patch page, the per-host packages tab and <code>konfig vulnerabilities</code> are all
              off. opting in is the same decision as agreeing to the lookup, since asking sends the
              fleet&rsquo;s package names and versions to the advisory service &mdash; the{' '}
              <Link to="/documentation" className="prose-link focus-ring">
                documentation
              </Link>{' '}
              has the rest.
              {error && (
                <>
                  {' '}
                  the controlplane said: <span className="text-foreground">{error}</span>.
                </>
              )}
            </>
          }
        />
      </Card>
    </div>
  )
}

// The route stays in the tree - it is assembled statically, so it has to - and
// the gate lives here instead. Nothing at all until the answer arrives: a page
// that renders "not found" first and the fleet a moment later teaches the
// reader to distrust both.
export function View() {
  const { data, isLoading, isError } = useQuery(agentsQuery())
  const [groupBy, setGroupBy] = useState('')
  const [search, setSearch] = useState('')
  const [posture, setPosture] = useState<PatchState | ''>('')
  const [sort, setSort] = useState<HostSort>('posture')
  const [direction, setDirection] = useState<SortDirection>('asc')
  const patch = usePatchFeature()
  // The same cached read `usePatchFeature` gates on, for the one field the gate
  // throws away: why the controlplane said no.
  const { data: report } = useQuery(vulnerabilitiesQuery())

  const rows = useMemo(() => (data ?? []).map(toRow), [data])
  const counts = useMemo(() => totals(rows), [rows])
  const facts = useMemo(() => groupableFacts(rows), [rows])

  // The search and the posture filter narrow the table only. The stat band and
  // the header count stay fleet-wide: they are the fleet's posture, and a band
  // that dropped to zero because somebody typed a hostname would be the same lie
  // as the one a failed fetch used to tell.
  const wanted = search.trim().toLowerCase()
  const visible = useMemo(
    () =>
      rows.filter(
        (row) =>
          (!wanted || row.name.toLowerCase().includes(wanted)) &&
          (!posture || rowState(row) === posture),
      ),
    [rows, wanted, posture],
  )
  const groups = useMemo(
    () => groupRows(visible, groupBy, (grouped) => sortHostRows(grouped, sort, direction)),
    [visible, groupBy, sort, direction],
  )

  // Clicking the column that is already sorted reverses it; clicking a new one
  // opens it the way the question is usually asked - most updates first, most
  // recently seen first, worst posture first.
  function onSort(column: HostSort) {
    if (column === sort) {
      setDirection(direction === 'asc' ? 'desc' : 'asc')
      return
    }
    setSort(column)
    setDirection(column === 'posture' ? 'asc' : 'desc')
  }

  // On a failed fetch `data` is undefined, so `rows` is empty and `totals([])` is
  // zeros the whole way across - a band reading "security updates 0 / not
  // reported 0" sitting directly above a card that says this is not a statement
  // about anybody's patch level. An em dash is the only honest value, the same
  // one an unreported cell uses and for the same reason.
  const stat = (value: number) => (isError ? '—' : value)

  if (!patch.resolved) return null
  // Only a controlplane that answered and said "off" gets the not-enabled page.
  // A failed advisory read used to arrive here too and 404 the whole feature,
  // even though everything below this line except the advisory panel reads agent
  // facts and needs no advisory data at all; the panel says the lookup failed,
  // and the fleet posture is still the truth about the fleet.
  if (!patch.enabled && !patch.failed) return <PatchDisabled error={report?.error} />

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
            <CopyCommand command={CONVERGE_COMMAND} />.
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
        <div className="flex flex-wrap items-center gap-2">
          {/* "security updates 4" is the actionable number on the page, and
              there was no way to act on it: the only way to see *which* four was
              to scan a fleet-sized table for red badges. The band stays
              fleet-wide (see above); this filters the table under it. */}
          {rows.length > 0 && (
            <>
              <span className="text-ui text-muted-foreground">posture</span>
              <Select
                value={posture || 'all'}
                onValueChange={(value) => setPosture(value === 'all' ? '' : (value as PatchState))}
              >
                <SelectTrigger className="h-8 w-44" aria-label="filter hosts by patch posture">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">any posture</SelectItem>
                  {(['security', 'reboot', 'pending', 'unknown', 'clean'] as PatchState[]).map(
                    (state) => (
                      <SelectItem key={state} value={state}>
                        {PATCH_STATE[state].label}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </>
          )}
          {facts.length > 0 && (
            <>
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
            </>
          )}
        </div>
      </div>

      {/* This was the one list page in the console with no search, so finding a
          single host in a fleet-sized table meant the browser's own find. Gated
          on there being rows, like every other list page: a filter over an empty
          table is a control with nothing to do. */}
      {rows.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search hosts by name" />
      )}

      {/* A filter that silently replaces the table below it is no feedback at all
          to a screen reader, which only ever reached the no-matches row at zero. */}
      {(wanted !== '' || posture !== '') && (
        <p aria-live="polite" className="sr-only">
          {visible.length} {visible.length === 1 ? 'host matches' : 'hosts match'}
        </p>
      )}

      {/* An unreachable controlplane must not render as a patched fleet, which
          is what an empty table would read as here. Its own wording rather than
          the shared ListError row: the sentence this page needs is not "we could
          not load hosts" but that none of what is on screen is a claim about
          anybody's patch level.
          Through EmptyState with tone="error" rather than as centred muted text
          on a bare card: the destructive circle is the whole point of that tone,
          and the one state that must not be mistaken for a clean fleet was the
          flattest, quietest block on the page. */}
      {isError ? (
        <Card className="py-12">
          <EmptyState
            icon={ServerCrashIcon}
            tone="error"
            title="could not load the fleet"
            hint="the request to the controlplane failed, so this is not a statement about anybody’s patch level."
          />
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
                <HostTable
                  rows={group.rows}
                  loading={isLoading}
                  filtered={wanted !== '' || posture !== ''}
                  sort={sort}
                  direction={direction}
                  onSort={onSort}
                />
              </ListCard>
            </div>
          ),
        )
      )}
    </div>
  )
}
