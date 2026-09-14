import { useState, type ComponentProps, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { InfoIcon, ShieldCheckIcon } from 'lucide-react'

import { vulnerabilitiesQuery } from '../queries'
import { cveOf, severityRank } from '../posture'
import { DateTooltip } from '@/components/DateTooltip'
import { ListCard, ListLoading, ListSearch } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// What advisory data says about the packages the fleet reported holding.
//
// The panel's job is as much about what it refuses to imply as what it shows.
// Two different situations render as an empty list - no host has reported an
// inventory, and a fleet with nothing known against it - and only the second is
// good news, so each says which one it is. Anything relayed names its source,
// because a verdict from an external database must never read as konfig's own.
//
// A third used to be handled here: lookup not configured. It is not any more,
// because the page this panel sits on does not exist when the feature is off
// (see ../enabled), so a report with `enabled` false never reaches this render.

const COLUMNS = 5

type BadgeVariant = ComponentProps<typeof Badge>['variant']

// Severity through the console's outcome variants rather than hand-written
// colours, so an advisory row reads as kin to a failed converge rather than as a
// page with its own palette. An unrecognised word is neutral, never reassuring.
function severityVariant(rank: number): BadgeVariant {
  if (rank >= 3) return 'error' // critical, high
  if (rank === 2) return 'warning' // medium, moderate
  if (rank === 1) return 'secondary' // low, negligible
  return 'outline' // a word nobody mapped: neutral, never reassuring
}

function SeverityBadge({ severity }: { severity: string }) {
  if (!severity) return <span className="text-muted-foreground/60">—</span>
  return <Badge variant={severityVariant(severityRank(severity))}>{severity.toLowerCase()}</Badge>
}

// A stated note rather than an empty table. Which of the three cases the reader
// is looking at is the most useful thing this panel can say when it has no rows.
function Note({ children }: { children: ReactNode }) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={COLUMNS} className="whitespace-normal py-8">
        <div className="mx-auto flex max-w-2xl items-start gap-2.5 text-sm text-muted-foreground">
          <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p>{children}</p>
        </div>
      </TableCell>
    </TableRow>
  )
}

// Which of the empty states applies, worked out once so the table body reads as
// a single decision rather than five stacked conditions.
export function Vulnerabilities() {
  const [search, setSearch] = useState('')
  const { data: report, isLoading, isError } = useQuery(vulnerabilitiesQuery())

  const wanted = search.trim().toUpperCase()
  const all = report?.vulnerabilities ?? []
  const rows = all.filter((row) => {
    if (!wanted) return true
    return (
      row.id.toUpperCase().includes(wanted) ||
      row.package.toUpperCase().includes(wanted) ||
      (row.aliases ?? []).some((alias) => alias.toUpperCase().includes(wanted))
    )
  })

  // Hosts the answer below does not cover, named once so the copy can agree with
  // itself about singular and plural.
  const uncovered = report ? report.total_hosts - report.inventoried_hosts : 0

  const note = (() => {
    if (isError) {
      return 'the request for advisory data failed, so this is not a statement about the fleet’s exposure.'
    }
    if (!report) return null
    if (report.error) return `lookup incomplete: ${report.error}`
    if (report.inventoried_hosts === 0) {
      return (
        <>
          no host has reported a package inventory yet, so there is nothing to match. collect one
          with <code>konfig run query packages</code>, or put it on a{' '}
          <Link to="/automation" className="underline underline-offset-4">
            schedule
          </Link>
          .
        </>
      )
    }
    if (all.length === 0) return 'nothing known against the packages the reporting hosts hold.'
    if (rows.length === 0) return 'nothing matches that search.'
    return null
  })()

  return (
    <div className="mb-4">
      <div className="mb-3 flex flex-wrap items-baseline gap-2">
        <h2 className="text-sm font-medium">known advisories</h2>
        {report?.enabled && (
          <span className="text-ui tabular-nums text-muted-foreground">
            {report.inventoried_hosts} of {report.total_hosts}{' '}
            {report.total_hosts === 1 ? 'host' : 'hosts'} inventoried
            {report.oldest_collected && (
              <>
                , oldest <DateTooltip date={report.oldest_collected} />
              </>
            )}
          </span>
        )}
      </div>

      {/* ListSearch rather than a bare Input: this and the host search sit on the
          same page, and two filter boxes a few hundred pixels apart with
          different chrome read as two different controls. */}
      {all.length > 0 && (
        <ListSearch
          value={search}
          onChange={setSearch}
          placeholder="search by CVE, advisory, or package"
        />
      )}

      {/* The coverage warning above the card rather than inside it: it qualifies
          everything below, and a fleet where half the hosts never reported is a
          fleet whose answer is half an answer. */}
      {report?.enabled && report.inventoried_hosts < report.total_hosts && (
        <p className="mb-2 text-ui text-warning">
          {uncovered} {uncovered === 1 ? 'host has' : 'hosts have'} no inventory and{' '}
          {uncovered === 1 ? 'is' : 'are'} not covered below.
        </p>
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>advisory</TableHead>
              <TableHead>severity</TableHead>
              <TableHead>package</TableHead>
              <TableHead>version</TableHead>
              <TableHead>affected hosts</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}
            {!isLoading && note && <Note>{note}</Note>}
            {!isLoading &&
              !note &&
              rows.map((row) => (
                <TableRow key={`${row.id}-${row.package}-${row.version}`} className="align-top">
                  <TableCell className="max-w-md whitespace-normal">
                    <div className="font-medium">{row.id}</div>
                    {/* The CVE beside the database's own id: a CVE number is what
                        an operator has in hand, a DSA is what the database calls
                        it. */}
                    {cveOf(row.aliases) && cveOf(row.aliases) !== row.id && (
                      <div className="text-ui text-muted-foreground">{cveOf(row.aliases)}</div>
                    )}
                    {row.summary && (
                      <div className="mt-0.5 text-ui text-muted-foreground">{row.summary}</div>
                    )}
                  </TableCell>
                  <TableCell>
                    <SeverityBadge severity={row.severity ?? ''} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{row.package}</TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-ui">
                    {row.version}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {/* The hosts are the answer, so they are links rather than a
                        count an operator then has to go and resolve. */}
                    <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                      {row.agents.map((agent) => (
                        <Link
                          key={agent}
                          to="/agents/$agentId"
                          params={{ agentId: agent }}
                          className="text-ui underline underline-offset-4 hover:text-foreground"
                        >
                          {agent}
                        </Link>
                      ))}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </ListCard>

      <p className="mt-1.5 flex items-start gap-1.5 text-ui text-muted-foreground">
        <ShieldCheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {/* The roadmap's own position, on the page rather than only in a comment:
            konfig reports exposure, it does not audit. */}
        <span>
          konfig reports exposure from what hosts said they have installed. it relays advisory data
          and is not a scanner: a package a distribution has patched without changing its version,
          and anything installed outside the package manager, are outside what this can see.
          {report?.source && (
            <>
              {' '}
              advisory data from <code>{report.source}</code>.
            </>
          )}
        </span>
      </p>
    </div>
  )
}
