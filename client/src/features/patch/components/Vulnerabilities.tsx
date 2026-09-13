import { useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ExternalLinkIcon,
  InfoIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from 'lucide-react'

import { agentsQuery } from '@/features/agents/queries'
import { vulnerabilitiesQuery } from '../queries'
import { cveOf, severityRank, sortAdvisories } from '../posture'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { ListCard, ListLoading, ListSearch } from '@/components/List'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
// A third is still not handled here: lookup not configured. The page this panel
// sits on renders its own "advisory lookup is not enabled" state and never gets
// as far as this render, so a report with `enabled` false never reaches it. The
// *failed* read, on the other hand, now does reach it (see ../enabled): the
// feature gate used to collapse a failed fetch into "off" and 404 the page, so
// the error note below was unreachable code for as long as it existed.

const COLUMNS = 5

// How many affected hosts a row spells out before it starts counting them. A
// `glibc` advisory on a 300-host fleet rendered 300 links in one table cell and
// pushed every other advisory off the screen.
const HOSTS_SHOWN = 5

type BadgeVariant = ComponentProps<typeof Badge>['variant']

// Severity through the console's outcome variants rather than hand-written
// colours, so an advisory row reads as kin to a failed converge rather than as a
// page with its own palette. An unrecognised word is neutral, never reassuring.
//
// Critical is the exception and the reason this is not a straight rank->variant
// map any more: `>= 3` put CRITICAL and HIGH in the same tinted red, so on the
// one surface where "critical" is the trigger word the colour system stopped
// distinguishing exactly where it matters. Critical takes the *filled*
// destructive swatch, which is only safe to write now that the duotone palette
// ships `--destructive-foreground` - the ink on that fill was undefined before,
// so a filled badge inherited whatever the cascade had and could not be trusted
// on either ground (the light one is cream, not white).
function severityVariant(rank: number): BadgeVariant {
  if (rank >= 3) return 'error' // critical, high
  if (rank === 2) return 'warning' // medium, moderate
  if (rank === 1) return 'secondary' // low, negligible
  return 'outline' // a word nobody mapped: neutral, never reassuring
}

function SeverityBadge({ severity }: { severity: string }) {
  // A bare dash said nothing at all to a screen reader, on a cell whose meaning
  // is "the source database published no rating" - which is not "low" and not
  // "none". The same treatment the unreported counts on the host table get.
  if (!severity) {
    return (
      <HintTooltip
        hint="this advisory carries no severity rating from the source database"
        underline={false}
        className="text-ui text-muted-foreground/80"
      >
        unrated
      </HintTooltip>
    )
  }

  const rank = severityRank(severity)
  return (
    <Badge
      variant={severityVariant(rank)}
      className={
        rank === 4 ? 'bg-destructive font-semibold text-destructive-foreground' : undefined
      }
    >
      {rank === 4 && <ShieldAlertIcon aria-hidden />}
      {/* No `.toLowerCase()`: index.css already lowercases `[data-slot='badge']`
          as a brand-voice rule, and doing it in JS as well meant the same string
          was cased twice by two mechanisms that could disagree. */}
      {severity}
    </Badge>
  )
}

// The advisory id, linked through to the database it came from.
//
// Going and reading the advisory is the single most likely next action on this
// panel, and it used to be a copy-paste into a search engine: the id, the CVE
// and even `source` (a URL) were all inert text. OSV is where konfig's own
// lookup resolves these ids, and it carries the distributions' ids (DSA, RHSA,
// GHSA) as well as its own, so one host answers for every row here.
function AdvisoryLink({ id, href, children }: { id: string; href: string; children?: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="prose-link focus-ring inline-flex items-center gap-1"
    >
      {children ?? id}
      <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span className="sr-only">opens in a new tab</span>
    </a>
  )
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
// A single frozen empty array for the `?? []` fallbacks that feed a useMemo.
//
// A fresh `[]` is a new identity every render, so while a query is still
// pending - or has failed - the memo below recomputed on every pass, which is
// exactly the work it was added to avoid. Once the data lands the reference is
// the query's own and stays stable, so this only matters at the edges; it is
// one constant rather than a useMemo per fallback.
const NONE: never[] = []

export function Vulnerabilities() {
  const [search, setSearch] = useState('')
  const { data: report, isLoading, isError } = useQuery(vulnerabilitiesQuery())

  // The fleet read this page has already made, for the host *names*. The
  // advisory report carries agent ids, and the id only defaults to the hostname
  // - `--name` sets the display name independently - so a fleet using distinct
  // names had the same machine appearing under two different labels a few
  // hundred pixels apart, on a panel whose whole job is naming affected hosts.
  const { data: agents } = useQuery(agentsQuery())
  const names = useMemo(
    () => new Map((agents ?? NONE).map((agent) => [agent.id, agent.name])),
    [agents],
  )

  const wanted = search.trim().toUpperCase()
  const all = report?.vulnerabilities ?? NONE
  // Worst first. The controlplane sorts by affected-host count, which is the
  // right tiebreak and the wrong headline (see sortAdvisories).
  const rows = useMemo(
    () =>
      sortAdvisories(
        all.filter((row) => {
          if (!wanted) return true
          return (
            row.id.toUpperCase().includes(wanted) ||
            row.package.toUpperCase().includes(wanted) ||
            (row.aliases ?? []).some((alias) => alias.toUpperCase().includes(wanted))
          )
        }),
      ),
    [all, wanted],
  )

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
          <Link to="/automation" className="prose-link focus-ring">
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

      {/* A search that silently replaces the rows below it tells a screen-reader
          user nothing: the only feedback was the no-matches row, which is only
          reached at zero. Announced only while the search is doing something. */}
      {wanted !== '' && (
        <p aria-live="polite" className="sr-only">
          {rows.length} {rows.length === 1 ? 'advisory matches' : 'advisories match'}
        </p>
      )}

      {/* The coverage warning above the card rather than inside it: it qualifies
          everything below, and a fleet where half the hosts never reported is a
          fleet whose answer is half an answer.
          As an Alert rather than the coloured paragraph it was: amber text with
          no icon and no container, floating above a card, is the quietest
          possible rendering of the sentence that limits everything under it. */}
      {report?.enabled && report.inventoried_hosts < report.total_hosts && (
        <Alert variant="warning" className="mb-2">
          <TriangleAlertIcon />
          <AlertDescription>
            {uncovered} {uncovered === 1 ? 'host has' : 'hosts have'} no inventory and{' '}
            {uncovered === 1 ? 'is' : 'are'} not covered below.
          </AlertDescription>
        </Alert>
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
              rows.map((row) => {
                const cve = cveOf(row.aliases)
                const shown = row.agents.slice(0, HOSTS_SHOWN)
                const rest = row.agents.slice(HOSTS_SHOWN)

                return (
                  <TableRow key={`${row.id}-${row.package}-${row.version}`} className="align-top">
                    <TableCell className="max-w-md whitespace-normal">
                      <div className="font-medium">
                        <AdvisoryLink
                          id={row.id}
                          href={`https://osv.dev/vulnerability/${row.id}`}
                        />
                      </div>
                      {/* The CVE beside the database's own id: a CVE number is what
                          an operator has in hand, a DSA is what the database calls
                          it. Linked to NVD, which is where a CVE number is
                          authoritative, rather than to OSV's view of it. */}
                      {cve && cve !== row.id && (
                        <div className="text-ui text-muted-foreground">
                          <AdvisoryLink id={cve} href={`https://nvd.nist.gov/vuln/detail/${cve}`} />
                        </div>
                      )}
                      {row.summary && (
                        <div className="mt-0.5 text-ui text-muted-foreground">{row.summary}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      <SeverityBadge severity={row.severity ?? ''} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {row.package}
                      {/* The ecosystem is what makes the package name mean
                          anything: `curl 7.88.1-10+deb12u5` and `curl 8.5.0-r0`
                          are two distributions, and the row gave no sign of it.
                          Empty means konfig could not map the host to an
                          ecosystem, which is itself worth showing. */}
                      <div className="text-ui text-muted-foreground">
                        {row.ecosystem || 'unmapped'}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-ui">
                      {row.version}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {/* The hosts are the answer, so they are links rather than a
                          count an operator then has to go and resolve - but the
                          count leads, so the blast radius is readable without
                          expanding anything. */}
                      <div className="text-ui text-muted-foreground">
                        {row.agents.length} {row.agents.length === 1 ? 'host' : 'hosts'}
                      </div>
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        {shown.map((agent) => (
                          <Link
                            key={agent}
                            to="/agents/$agentId"
                            params={{ agentId: agent }}
                            className="prose-link focus-ring text-ui"
                          >
                            {names.get(agent) ?? agent}
                          </Link>
                        ))}
                        {rest.length > 0 && (
                          <HintTooltip
                            hint={rest.map((agent) => names.get(agent) ?? agent).join(', ')}
                            className="text-ui text-muted-foreground"
                            contentClassName="max-w-xs"
                          >
                            +{rest.length} more
                          </HintTooltip>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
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
              {/* `source` is a URL, and it was rendered inside a `code` span -
                  so the one genuine href the panel had was the one thing on it
                  that could not be followed. */}
              advisory data from{' '}
              <a
                href={report.source}
                target="_blank"
                rel="noreferrer"
                className="prose-link focus-ring font-mono"
              >
                {report.source}
              </a>
              .
            </>
          )}
        </span>
      </p>
    </div>
  )
}
