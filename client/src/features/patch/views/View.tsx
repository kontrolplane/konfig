import { memo, useDeferredValue, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  CircleHelpIcon,
  DownloadIcon,
  PackageIcon,
  RefreshCw,
  RotateCcwIcon,
  ServerOffIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from 'lucide-react'
import { toast } from 'sonner'

import { agentsQuery } from '@/features/agents/queries'
import { PatchBadge } from '../components/PatchBadge'
import { Vulnerabilities } from '../components/Vulnerabilities'
import { usePatchFeature } from '../enabled'
import {
  groupRows,
  groupableFacts,
  toCSV,
  toRow,
  totals,
  type PatchGroup,
  type PatchRow,
} from '../posture'
import type { Agent } from '@/lib/api/types'
import { DateTooltip } from '@/components/DateTooltip'
import { labelClass } from '@/components/typography'
import {
  EmptyState,
  ListBody,
  ListCard,
  ListSearch,
  RowChevron,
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
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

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

// One PatchRow per agent object, kept for as long as React Query keeps that
// object. The fleet read polls every ten seconds and structural sharing hands
// back the same object for every agent whose payload did not change, so caching
// on it is what lets HostRow's memo below skip those rows on a poll - a fresh
// `toRow` each time would give every row a new identity and re-render the whole
// fleet to show the one host whose heartbeat moved. Weak, so a row goes when the
// cache lets its agent go. Safe because both sides are treated as immutable.
const ROWS = new WeakMap<Agent, PatchRow>()

function cachedRow(agent: Agent): PatchRow {
  let row = ROWS.get(agent)
  if (!row) {
    row = toRow(agent)
    ROWS.set(agent, row)
  }
  return row
}

// Memoised: a fleet is thousands of these, and the page re-renders on every
// keystroke in the host search and every poll. The row prop is identity-stable
// (see cachedRow), so a row whose host did not change is one reference check.
const HostRow = memo(function HostRow({ row }: { row: PatchRow }) {
  return (
    <RowLink to="/agents/$agentId" params={{ agentId: row.id }}>
      <TableCell className="w-8 pr-0">
        <StatusDot status={row.status} />
      </TableCell>
      {/* The fill column is the name, not the posture badge where it used to
          be: the badge holds one of five words we wrote ourselves, so it is
          fixed-length by construction and was exactly the wrong column to hand
          the table's spare width to - §4's "never on a fixed-length one".
          whitespace-normal + break-words rather than RowFill's `truncate`: a
          hostname is the row's subject and there is no tooltip or second copy
          of it here, so wrapping it is readable where clipping it is not.
          `w-full` with a `min-w-48` floor, and *not* RowFill's `w-full max-w-0`
          - which is the geometry this carried, and it collapsed the column. In
          a 1264px render it looked right; at a 560px container (a 1000px window
          beside the 18rem sidebar) max-content of zero let every other column
          take what it wanted and the host column was left about four characters
          wide, so each hostname rendered as a fourteen-line stack of fragments
          - `014.` / `rack` / `b12.` / `pro` / `d.ko` - and one row was 290px
          tall. §3's collapse, reached through max-w-0 instead of break-all.
          The floor is what auto layout cannot go below, and below it the
          table's own container scrolls (ui/table) rather than the cell shredding
          its content. */}
      <RowName
        to="/agents/$agentId"
        params={{ agentId: row.id }}
        className="w-full min-w-48 whitespace-normal break-words"
      >
        {row.name}
      </RowName>
      <TableCell>
        <PatchBadge row={row} />
      </TableCell>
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
})

// Hoisted so ListBody is handed the same object every render rather than a new
// one per group per keystroke.
const HOSTS_EMPTY = {
  icon: ShieldCheckIcon,
  title: 'no agents are registered',
  hint: 'an agent reports its patch posture on its heartbeat once KONFIG_PATCH_FACTS_ENABLED is set on it, so this fills in as the fleet enrols.',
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
          {/* The dot column has no visible heading, but a header cell with no
              name leaves a screen reader announcing each dot's status under
              nothing. The chevron column beside the last one is decoration,
              which is why that one is hidden instead, as on the jobs list. */}
          <TableHead className="w-8">
            <span className="sr-only">status</span>
          </TableHead>
          <TableHead>host</TableHead>
          <TableHead>posture</TableHead>
          <TableHead className="text-right">pending</TableHead>
          <TableHead className="text-right">security</TableHead>
          <TableHead className="text-right">last seen</TableHead>
          <TableHead aria-hidden className="w-10" />
        </TableRow>
      </TableHeader>
      {/* ListBody rather than the four stacked conditions this was: it renders
          the tbody itself, so the element whose content is being swapped is the
          one carrying `aria-busy`, and the skeleton announces once instead of
          once per grey bar.
          `isError` is false on purpose. A failed fleet read replaces this whole
          card with the wording below, which says the thing the shared error row
          cannot - that nothing on screen is a claim about anybody's patch level
          - so the table is never rendered in that state at all. Passing the
          query's own `isError` here would put a second, weaker error reading
          inside a card the page has already replaced. */}
      <ListBody
        state={{ isPending: loading, isError: false }}
        rows={rows.length}
        filtered={filtered}
        colSpan={COLUMNS}
        subject="hosts"
        empty={HOSTS_EMPTY}
      >
        {rows.map((row) => (
          <HostRow key={row.id} row={row} />
        ))}
      </ListBody>
    </Table>
  )
}

// The heading over one group of hosts, when the reader has grouped the table by
// a fact.
//
// Exported, and that is the only reason it is a component of its own: the
// heading appears only once a fact is picked from the select below, which needs
// a client mount, so it is unreachable from a static render of the page - and it
// is the one element here holding an unbounded value (see the data-verbatim
// note) in an `h3`, which is exactly what the layout harness has to be able to
// look at.
export function GroupHeading({ group }: { group: PatchGroup }) {
  return (
    <div className="mb-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      {/* data-verbatim, and not cosmetically: the heading is a fact *value* off
          the agent - `Debian`, `eu-west-1`, a hostname - and index.css
          lowercases every h3 as chrome. A group headed "debian" over hosts that
          reported "Debian" is the console misquoting the fleet back to the
          operator who named it. Our own "(not reported)" key is lowercase in the
          source already.
          break-words and a measure: a fact value is operator-written and
          unbounded - a 58-character datacentre name, or the whole of
          `Debian GNU/Linux 12 (bookworm), backports enabled` - so it needs to
          be allowed to break, and it needs a measure so a long one does not run
          the full width of a laptop screen. Not break-all, which would split
          `frankfurt` across two lines to no purpose. */}
      <h3 data-verbatim className="max-w-2xl min-w-0 text-sm font-medium break-words">
        {group.key}
      </h3>
      {/* nowrap, with the wrap moved to the row: squeezed as a flex sibling of a
          long heading this broke "1 host" into "1" and "host" on two lines. */}
      <span className="text-ui whitespace-nowrap tabular-nums text-muted-foreground">
        {group.totals.hosts} {group.totals.hosts === 1 ? 'host' : 'hosts'}
        {group.totals.security > 0 && `, ${group.totals.security} with security updates`}
      </span>
    </div>
  )
}

// The revoke is deferred a tick rather than run straight after the click:
// Firefox and Safari start the download asynchronously, and revoking the object
// url in the same task can cancel it, which left the button looking like it did
// nothing. The toast is the other half of that - a download is a side effect the
// page itself never shows, so it says what was written and how many hosts it
// holds.
function downloadCSV(rows: PatchRow[]) {
  try {
    const blob = new Blob([toCSV(rows)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'patch-posture.csv'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
    toast.success(
      `exported ${rows.length} ${rows.length === 1 ? 'host' : 'hosts'} to patch-posture.csv`,
    )
  } catch {
    toast.error('could not export the csv')
  }
}

// The route stays in the tree - it is assembled statically, so it has to - and
// the gate lives here instead. Nothing at all until the answer arrives: a page
// that renders "not found" first and the fleet a moment later teaches the
// reader to distrust both.
export function View() {
  // `isPending`, not v5's `isLoading` (which is `isPending && isFetching`). The
  // two differ exactly when the query is pending but not fetching - a browser
  // that has gone offline, so React Query has paused the request - and there
  // `isLoading` is false, which sent the table straight to "no agents are
  // registered": a fleet declared empty because the laptop lost its wifi. The
  // fleet read polls every ten seconds, and `isPending` is false throughout a
  // background refetch, so nothing here flashes a skeleton on a poll either.
  const { data, isPending, isError, isFetching, refetch } = useQuery(agentsQuery())
  const [groupBy, setGroupBy] = useState('')
  const [search, setSearch] = useState('')
  const patch = usePatchFeature()

  const rows = useMemo(() => (data ?? []).map(cachedRow), [data])
  const counts = useMemo(() => totals(rows), [rows])
  const facts = useMemo(() => groupableFacts(rows), [rows])

  // The search narrows the table only. The stat band and the header count stay
  // fleet-wide: they are the fleet's posture, and a band that dropped to zero
  // because somebody typed a hostname would be the same lie as the one a failed
  // fetch used to tell.
  //
  // Filtered against the deferred copy of the search, so the input repaints on
  // the keystroke and the table catches up at lower priority. Clearing a search
  // over a fleet of thousands mounts thousands of rows, and doing that inside the
  // keystroke's own render holds the box up until every row has mounted.
  const deferredSearch = useDeferredValue(search)
  const wanted = deferredSearch.trim().toLowerCase()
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
  //
  // Through Stat's own `error` prop now, not the local helper that used to map
  // each value to a dash string. Stat grew the prop for this page and says so;
  // what the helper could not do from out here is attach the word - a dash
  // swapped in as a value reads correctly and is announced as a bare "—", which
  // is indistinguishable from a value that is legitimately absent. The tile now
  // carries "unavailable" as sr-only text beside it, and §2 does not let "we do
  // not know" be carried by a glyph alone.

  if (!patch.resolved) return null

  // The sixth state, and the reason it is not folded into the fifth. `enabled`
  // is false both for a deployment that never turned the feature on and for one
  // whose report could not be fetched - the hook resolves a failed read to off,
  // so that nothing *offers* a page that will not load - and this page read that
  // boolean alone, so it answered both with "page not found". An operator whose
  // controlplane was merely unreachable was told the patch page does not exist:
  // a claim about their deployment the console had no basis for, on the one
  // feature where the wrong reading is somebody believing a fleet is patched.
  //
  // What it renders instead is the page, because the page does not depend on the
  // advisory read. Everything above the advisory panel comes from the fleet's own
  // facts, and blanking all of it because one panel's request failed is the
  // partial-failure bug the standard names - the advisory panel says what
  // happened to *it*, in the card the reader is looking at, and the posture that
  // is genuinely known stays on screen.
  if (!patch.enabled && !patch.failed) return <NotFound />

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
        {/* auto-fit on the *container*, not `sm:grid-cols-4` on the viewport,
            which is what this was. The sidebar is a fixed 18rem, so a 1000px
            window gives the page about 650px of container while `sm:` is very
            much on - four tracks of ~160px, and Stat truncates its label to fit,
            so the band read "security…  updates …  awaiting…  not repo…". Every
            one of the four labels, on the page whose whole subject they name.
            13rem is the measured floor for the longest of them; below three
            tracks' worth of room the band drops to two and then one, which is
            the point of auto-fit. It does mean a 3-up row with the fourth tile
            beneath it at some widths - the same trade the agent detail page's
            band already makes, and the readable end of it. */}
        <StatBand cols="grid-cols-[repeat(auto-fit,minmax(13rem,1fr))]">
          {/* The tile counts *hosts*; the sub counts the updates waiting on them,
              which is a sum across hosts and not a number of distinct packages -
              "8 packages across the fleet" read as the latter and was wrong. It is
              dropped at zero, where it says nothing the headline has not. */}
          <Stat
            label="security updates"
            value={counts.security}
            error={isError}
            sub={
              !isError && counts.securityPackages > 0
                ? `${counts.securityPackages} waiting in total`
                : undefined
            }
            icon={<ShieldAlertIcon className="size-4" />}
            alert={!isError && counts.security > 0}
            loading={isPending}
          />
          <Stat
            label="updates pending"
            value={counts.pending}
            error={isError}
            sub={
              !isError && counts.pendingPackages > 0
                ? `${counts.pendingPackages} waiting in total`
                : undefined
            }
            icon={<PackageIcon className="size-4" />}
            loading={isPending}
          />
          <Stat
            label="awaiting reboot"
            value={counts.reboot}
            error={isError}
            sub="a patch applied that is not running yet"
            icon={<RotateCcwIcon className="size-4" />}
            loading={isPending}
          />
          {/* Its own tile rather than folded into a clean count. A host that
              reported nothing has not said it is patched, and a page that quietly
              counted it as clean would be the one thing this page must not do. */}
          <Stat
            label="not reported"
            value={counts.unknown}
            error={isError}
            sub="no posture from these hosts, which is not the same as clean"
            icon={<CircleHelpIcon className="size-4" />}
            loading={isPending}
          />
        </StatBand>
      </div>

      {/* Advisories above the host table: "what is known against us" is the
          question somebody arrives with, and "which hosts are behind" is the one
          they work through afterwards. */}
      <Vulnerabilities />

      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        {/* labelClass rather than the hand-written `text-sm font-medium` this
            was: §4 and components/typography name one style for a section
            heading, and this page had the third of the three variants that
            existed before it was extracted, so "hosts" and "known advisories"
            read as a different kind of thing from "fleet convergence" one page
            over. */}
        <h2 className={labelClass}>hosts</h2>
        {facts.length > 0 && (
          <div className="flex items-center gap-2">
            <span className="text-ui text-muted-foreground">group by</span>
            <Select
              value={groupBy || 'none'}
              onValueChange={(value) => setGroupBy(value === 'none' ? '' : value)}
            >
              <SelectTrigger className="h-8 w-44" aria-label="group hosts by a fact">
                {/* data-verbatim: the selected value is a fact *key*, which is
                    whatever the operator named it in their konfig.hcl, and the
                    trigger is a <button> - which index.css lowercases as
                    chrome. `Location` and `location` are two different facts,
                    and only one of them exists. The one value that is our own
                    copy ("nothing") is written lowercase already, so exempting
                    the whole trigger changes nothing about it. */}
                <SelectValue data-verbatim />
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

      {/* An unreachable controlplane must not render as a patched fleet, which
          is what an empty table would read as here. Its own wording rather than
          the shared ListError row: the sentence this page needs is not "we could
          not load hosts" but that none of what is on screen is a claim about
          anybody's patch level. */}
      {/* EmptyState with the error tone, the shape the audit page's access
          notice and the other card-level states use, rather than a line of
          centred text: the destructive circle is what keeps it from reading as
          the empty fleet it is the opposite of. The retry is the one action the
          reader has - the read polls, but ten seconds is a long time to stare at
          a failure with no way to ask again. */}
      {isError ? (
        <Card className="items-center gap-4 py-10">
          <EmptyState
            tone="error"
            icon={ServerOffIcon}
            title="could not load the fleet"
            hint={
              <>
                the request to the controlplane failed, so this is not a statement about
                anybody&rsquo;s patch level.
              </>
            }
          />
          <Button
            variant="outline"
            size="sm"
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-busy={isFetching}
          >
            <RefreshCw aria-hidden className={isFetching ? 'animate-spin' : undefined} />
            retry
          </Button>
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
              {group.key && <GroupHeading group={group} />}
              <ListCard>
                <HostTable rows={group.rows} loading={isPending} filtered={wanted !== ''} />
              </ListCard>
            </div>
          ),
        )
      )}
    </div>
  )
}
