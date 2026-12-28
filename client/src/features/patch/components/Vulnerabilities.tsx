import { memo, useDeferredValue, useMemo, useState, type ComponentProps } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ExternalLinkIcon,
  PackageSearchIcon,
  RefreshCw,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from 'lucide-react'

import { vulnerabilitiesQuery } from '../queries'
import { cveOf, severityOf, sortAdvisories, type Severity } from '../posture'
import { DateTooltip } from '@/components/DateTooltip'
import { labelClass } from '@/components/typography'
import { HintTooltip } from '@/components/HintTooltip'
import { ListBody, ListCard, ListSearch } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { Vulnerability } from '@/lib/api/types'

// What advisory data says about the packages the fleet reported holding.
//
// The panel's job is as much about what it refuses to imply as what it shows.
// Four different situations render as a table with no rows - no host has
// reported an inventory, a lookup that failed upstream, a request that never
// reached the controlplane, and a fleet with nothing known against it - and only
// the last is good news, so each says which one it is. Anything relayed names its
// source, because a verdict from an external database must never read as
// konfig's own.
//
// A fifth used to be handled here: lookup not configured. It is not any more,
// because the page this panel sits on does not exist when the feature is off
// (see ../enabled), so a report with `enabled` false never reaches this render.

const COLUMNS = 5

type BadgeVariant = ComponentProps<typeof Badge>['variant']

// Severity through the console's outcome variants rather than hand-written
// colours, so an advisory row reads as kin to a failed converge rather than as a
// page with its own palette. `unknown` is neutral, never reassuring - and it is
// a case in this table rather than a default, so a sixth severity cannot be
// added to ../posture without this file being made to answer for it.
const SEVERITY_VARIANT: Record<Severity, BadgeVariant> = {
  critical: 'error',
  high: 'error',
  medium: 'warning',
  low: 'secondary',
  unknown: 'outline',
}

// The badge carries the word as well as the colour (§2), and the word is the
// console's own vocabulary rather than the database's: index.css lowercases
// every badge, so relaying `MODERATE` or `CVSS_V3 9.8` through one renders it
// mis-cased, and the point of ../posture's severityOf is that those two are
// *medium* and *critical* whoever said them.
//
// Two things it deliberately does not do. It does not lowercase a word it could
// not place - that one keeps `data-verbatim` and the database's own casing,
// because a string nobody mapped is data, not copy. And it does not throw the
// original away when it relabelled one: the band is what a reader acts on, the
// exact string is what they quote into a ticket, so it stays reachable as the
// hint (which HintTooltip also renders sr-only, so it survives tooltips being
// switched off).
function SeverityBadge({ severity }: { severity: string }) {
  const stated = severity.trim()
  const known = severityOf(stated)

  // Nothing stated at all. The dash goes through HintTooltip rather than sitting
  // in a bare span for the same reason the patch table's unreported counts do: a
  // dash on its own is silent to a screen reader, on a page whose whole thesis
  // is that "no answer" is not "no problem".
  if (!stated) {
    return (
      <HintTooltip
        hint="no severity stated by the advisory database"
        underline={false}
        className="text-muted-foreground/60"
      >
        —
      </HintTooltip>
    )
  }

  // shape="block" for this one badge, and `pill` for the five below it. The
  // mapped words are our own vocabulary - one short word that always fits - but
  // an unmapped severity is whatever the scanner said, and a 55-character
  // `unimportant (end-of-life, no DSA will be issued for bookworm)` rendered in
  // a `pill` as a single 560px nowrap line that decided the severity column's
  // width. §3 of the layout standard: data-bearing chips take `block`, which
  // caps the width, wraps it and lets it grow instead of being cut.
  if (known === 'unknown') {
    return (
      <Badge data-verbatim shape="block" variant={SEVERITY_VARIANT.unknown}>
        {stated}
      </Badge>
    )
  }

  const badge = <Badge variant={SEVERITY_VARIANT[known]}>{known}</Badge>
  if (stated.toLowerCase() === known) return badge

  return (
    <HintTooltip hint={stated} underline={false}>
      {badge}
    </HintTooltip>
  )
}

// An advisory id that OSV will resolve, as a real link out.
//
// The id is scanner-supplied and an href is one of the few places a string
// becomes executable, so it is never interpolated as handed over: the pattern
// admits letters, digits and single hyphens only, which is every database id
// shape in circulation (CVE-2024-2398, DSA-5610-1, GHSA-xxxx-yyyy-zzzz,
// RHSA-2024:1234 is rejected by the colon and stays text) and nothing carrying a
// scheme, a slash or a colon. encodeURIComponent is the second half of that
// belt, on a base url that is a literal.
//
// Gated on the report's own source, which is the half that is easy to skip:
// KONFIG_ADVISORIES_ENDPOINT can point at an OSV-compatible mirror inside a
// private network (see internal/controlplane/advisories), whose ids osv.dev has
// never heard of. A link that 404s is worse than the plain text it replaced, so
// a deployment on a mirror gets the text.
const ADVISORY_ID = /^[A-Za-z]{2,10}(?:-[A-Za-z0-9]{1,16}){1,4}$/
const OSV_HOSTS = ['osv.dev', 'api.osv.dev']

// The source half is answered once per report rather than once per row: it is
// the same string on every row, and `new URL` on each of a few thousand rows on
// every render was parsing one url a few thousand times.
function isOsvSource(source: string | undefined): boolean {
  try {
    return OSV_HOSTS.includes(new URL(source ?? '').hostname)
  } catch {
    return false
  }
}

function advisoryHref(id: string, osv: boolean): string | undefined {
  if (!osv || !ADVISORY_ID.test(id)) return undefined
  return `https://osv.dev/vulnerability/${encodeURIComponent(id)}`
}

// target="_blank" with rel="noreferrer noopener": the console is a long-lived
// tab an operator is working in, so an advisory must not navigate away from it,
// and a bare _blank hands the opener to the database. The accessible name keeps
// the id in it - "opens DSA-5610-1 on osv.dev" - because "external link" repeated
// down a column of twelve tells a screen-reader user which twelve links they
// have but not which one they are on.
function AdvisoryId({ id, osv }: { id: string; osv: boolean }) {
  const href = advisoryHref(id, osv)
  if (!href) return <div className="font-medium break-words">{id}</div>

  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="focus-ring inline-flex items-center gap-1 rounded-sm font-medium break-words underline decoration-border underline-offset-4 hover:decoration-foreground"
    >
      {id}
      <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
      <span className="sr-only">(opens {id} on osv.dev in a new tab)</span>
    </a>
  )
}

// One advisory's row, memoised. A fleet-wide report runs to thousands of rows
// and the panel re-renders on every keystroke in its search; the row object
// comes out of React Query's cache, so it keeps its identity across renders and
// refetches until its payload changes, and a surviving row costs a reference
// check rather than re-rendering its badge, its links and every affected host.
const AdvisoryRow = memo(function AdvisoryRow({ row, osv }: { row: Vulnerability; osv: boolean }) {
  const cve = cveOf(row.aliases)
  return (
    // `[&>td]:align-top`, not the `align-top` this carried: ui/table
    // writes `align-middle` on every TableCell, and vertical-align
    // is not inherited, so a class on the `tr` did nothing at all.
    // It showed up the moment a row grew: the advisory id, its CVE
    // and its summary floated in the vertical middle of a row twelve
    // affected hosts had made 500px tall, half a screen below the
    // hosts they belong to. The child selector out-specifies the
    // cell's own class, which is what makes one class on the row
    // enough for all five cells.
    <TableRow className="[&>td]:align-top">
      {/* whitespace-normal + break-words: a summary is a sentence
          and a package name is one unbroken token, and without both
          the cell pins itself to one line and scrolls the table
          sideways over the sentence. The table's own container
          scrolls (ui/table), so the page body never does.
          `min-w-56` is the floor, and it is the half that was
          missing. Auto table layout gives a column its min-content
          width when a sibling asks for more than the table has, and
          the two things in here that were `break-all` - the advisory
          id and the CVE - made that min-content one character. What
          rendered was a 100px column holding `DSA-5610` / `-1` and
          `CVE-2026-4` / `711`, with a 200-character summary below it
          as a twelve-line sliver and a 1400px-tall row. */}
      <TableCell className="max-w-md min-w-72 whitespace-normal break-words">
        <AdvisoryId id={row.id} osv={osv} />
        {/* The CVE beside the database's own id: a CVE number is what
            an operator has in hand, a DSA is what the database calls
            it. Text rather than a second link, so the row has one
            obvious way out to the advisory instead of two that
            resolve to the same page.
            break-words, not break-all: a CVE number is an opaque
            token, so it wants the cap this cell already has and a
            break only when one is forced - never a number split
            mid-year down a narrow column. */}
        {cve && cve !== row.id && (
          <div className="text-ui break-words text-muted-foreground">{cve}</div>
        )}
        {row.summary && <div className="mt-0.5 text-ui text-muted-foreground">{row.summary}</div>}
      </TableCell>
      {/* No cap, and the cap this carried (`max-w-40`) was dead
          code rather than a wrong value. Auto table layout answers
          the `w-full max-w-0` fill below by giving every other
          column its *min-content*, so this column is already as
          narrow as it can be and a maximum above that can never
          bind. Proved rather than reasoned: rendered with
          `max-w-40` and with `max-w-96`, against the 60-character
          verbatim severity in this page's own fixture, the two PNGs
          were byte-identical. The badge's `shape="block"`
          (max-w-full) still resolves against this cell, which is
          what actually bounds the words - a `min-w-*` floor is the
          lever that moves a column in here (see the version cell
          below), not a cap. */}
      <TableCell className="whitespace-normal">
        <SeverityBadge severity={row.severity ?? ''} />
      </TableCell>
      {/* Both of these were `whitespace-nowrap`, which is the wrong
          treatment for either: a package name is a hyphenated
          identifier (`python3-multipart-formdata-parser`) and a
          version is a *range* with a space in it
          (`>=3.0.0 <3.0.13-1~deb12u1`), so both have real break
          opportunities and nowrap was spending 230px of table width
          refusing to take them. break-words with a floor, per §4:
          the floor is what keeps the column from collapsing to its
          longest fragment. */}
      <TableCell className="min-w-28 whitespace-normal break-words">{row.package}</TableCell>
      {/* A wider floor than the package beside it, and §8's typical
          content is what asked for it: `min-w-28` leaves 72px
          inside px-4, and a plain `1.3.dfsg-3` is 77px of mono - so
          the one advisory in the fixture with an ordinary dpkg
          version rendered `1.3.dfsg-` over `3`, a single character
          on a second line, while the affected-hosts column beside
          it held one short link and 400px of nothing. That is §8.1
          and §8.6 at once: the fill column takes the spare width
          first, so every floor here has to hold a typical value on
          its own. 11rem holds ~17 characters, which is every dpkg
          version this table sees; a *range*
          (`>=3.0.0 <3.0.13-1~deb12u1`) still wraps, at its own
          space, which is the fallback working. */}
      <TableCell className="min-w-44 whitespace-normal break-words font-mono text-ui">
        {row.version}
      </TableCell>
      {/* `w-full max-w-0` is RowFill's geometry (components/List.tsx),
          spelled out because this cell's child is a flex row rather
          than RowFill's own div. It is this table's one fill column:
          the hosts are what the reader came for, and the other four
          hold an id, a word, a package and a version.
          It is also the fix for the overflow that squeezed every
          other column. A `flex-wrap` row's max-content is the sum of
          its children on one line, so twelve 70-character hostnames
          asked for ~5000px, auto layout handed this column the
          table's entire width, and `advisory`, `package`, `version`
          and the `affected hosts` header itself were pushed off the
          right of the card. max-content of zero is what stops an
          unbounded list deciding the table's width. */}
      <TableCell className="w-full max-w-0 whitespace-normal">
        {/* The hosts are the answer, so they are links rather than a
            count an operator then has to go and resolve. min-w-0 and
            break-words on each: a hostname is a dotted identifier and
            as a flex child it would otherwise be floored at its own
            content width and push the column past the card.
            break-words rather than the break-all this was: with the
            cell capped, break-all only buys the right to split
            `kubernetes-worker-node-014` mid-word, and it floors the
            column at one character.
            focus-ring and the border-coloured underline the advisory
            link in the first column wears: these were the only links in
            the table with no visible focus, so tabbing across a row of
            twelve hosts lost the cursor after the advisory. */}
        <div className="flex flex-wrap gap-x-2 gap-y-0.5">
          {row.agents.map((agent) => (
            <Link
              key={agent}
              to="/agents/$agentId"
              params={{ agentId: agent }}
              className="focus-ring min-w-0 rounded-sm text-ui break-words underline decoration-border underline-offset-4 hover:decoration-foreground"
            >
              {agent}
            </Link>
          ))}
        </div>
      </TableCell>
    </TableRow>
  )
})

export function Vulnerabilities() {
  const [search, setSearch] = useState('')
  // `isPending`, not v5's `isLoading`: the two differ when the query is pending
  // but paused (an offline browser), where `isLoading` is false and this panel
  // went straight to "nothing known against the packages" - the one sentence it
  // must not say on the strength of no answer at all.
  const { data: report, isPending, isError, isFetching, refetch } = useQuery(vulnerabilitiesQuery())

  // The search filters against its deferred copy, so the box repaints on the
  // keystroke and a table of thousands of advisories follows at lower priority
  // instead of inside the keystroke's own render.
  const deferredSearch = useDeferredValue(search)
  const wanted = deferredSearch.trim().toUpperCase()
  // Worst-first, which is not the order the controlplane sends (it sorts by how
  // many hosts an advisory affects). Sorted before filtering so the order does
  // not depend on what the operator typed.
  //
  // Memoised on the report rather than redone per render, and the upper-cased
  // text each row is searched by is worked out here alongside it: the sort is
  // n log n and the case-folding is a string per id, package and alias, and
  // neither changes as the operator types - only the cheap `includes` does.
  const vulnerabilities = report?.vulnerabilities
  const indexed = useMemo(
    () =>
      sortAdvisories(vulnerabilities ?? []).map((row) => ({
        row,
        haystack: [row.id, row.package, ...(row.aliases ?? [])].map((text) => text.toUpperCase()),
      })),
    [vulnerabilities],
  )
  const rows = useMemo(
    () =>
      (wanted
        ? indexed.filter(({ haystack }) => haystack.some((text) => text.includes(wanted)))
        : indexed
      ).map(({ row }) => row),
    [indexed, wanted],
  )
  const source = report?.source
  const osv = useMemo(() => isOsvSource(source), [source])

  // Hosts the answer below does not cover, named once so the copy can agree with
  // itself about singular and plural.
  const uncovered = report ? report.total_hosts - report.inventoried_hosts : 0

  // Which reading applies when there are no rows, worked out once. The three
  // differ only in what they refuse to imply, which is the whole panel: a failed
  // lookup and a clean fleet are the same empty table and the opposite
  // conclusion. The fourth and fifth readings - the request itself failed, and a
  // search that excluded everything - are ListBody's, from `state` and
  // `filtered`.
  const empty = report?.error
    ? {
        icon: ShieldAlertIcon,
        title: 'the advisory lookup did not complete',
        hint: 'so there is nothing to show and nothing to conclude from it: the packages in hand were never answered for.',
      }
    : report && report.inventoried_hosts === 0
      ? {
          icon: PackageSearchIcon,
          title: 'no host has reported a package inventory yet',
          hint: (
            <>
              there is nothing to match advisories against. collect one with{' '}
              <code>konfig run query packages</code>, or put it on a{' '}
              <Link to="/automation" className="focus-ring rounded-sm underline underline-offset-4">
                schedule
              </Link>
              .
            </>
          ),
        }
      : {
          icon: ShieldCheckIcon,
          title: 'nothing known against the packages the reporting hosts hold',
          hint: 'a narrower claim than a clean fleet, and the only one this panel is in a position to make.',
        }

  return (
    <div className="mb-4">
      <div className="mb-3 flex flex-wrap items-baseline gap-2">
        {/* labelClass: one style for a section heading, from
            components/typography. See the host section on the page this sits on. */}
        <h2 className={labelClass}>known advisories</h2>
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
        {/* The way back from a failed read, beside the heading it qualifies.
            This read does not poll (queries.ts: it is cached upstream for a
            day), so without a button the error row below stood until the
            five-minute stale window ran out and the page was revisited. Only on
            error: a refresh on a healthy panel is a button that re-asks
            somebody else's free service for the answer already on screen. */}
        {isError && (
          <Button
            variant="outline"
            size="sm"
            className="ml-auto self-center"
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-busy={isFetching}
          >
            <RefreshCw aria-hidden className={isFetching ? 'animate-spin' : undefined} />
            retry
          </Button>
        )}
      </div>

      {/* ListSearch rather than a bare Input: this and the host search sit on the
          same page, and two filter boxes a few hundred pixels apart with
          different chrome read as two different controls. */}
      {indexed.length > 0 && (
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

      {/* A lookup that failed upstream qualifies the rows rather than replacing
          them. It used to replace them: the note took over the table body, so a
          report that carried both an error and some findings - which is what a
          partial lookup is - showed the error and hid every advisory it had
          managed to match. The rows are the useful half; what the error adds is
          that they are not the whole answer. */}
      {report?.error && (
        <p className="mb-2 text-ui text-warning">lookup incomplete: {report.error}</p>
      )}

      <ListCard>
        <Table stickyHeader regionLabel="advisories">
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>advisory</TableHead>
              <TableHead>severity</TableHead>
              <TableHead>package</TableHead>
              <TableHead>version</TableHead>
              <TableHead>affected hosts</TableHead>
            </TableRow>
          </TableHeader>
          {/* ListBody owns the five states and their order (§1), the tbody's
              `aria-busy`, and the single announcement for the skeleton. The
              hand-rolled body it replaces had no error branch at all: a failed
              request fell through to the note that says nothing is known against
              these packages, which is the one reading this panel exists to keep
              apart from the others. `subject` names advisory data rather than
              "advisories" so the error sentence is about the answer, not about
              the findings it would have contained. */}
          <ListBody
            state={{ isPending, isError }}
            rows={rows.length}
            filtered={wanted !== ''}
            colSpan={COLUMNS}
            subject="advisory data"
            label="advisories"
            empty={empty}
          >
            {rows.map((row) => (
              <AdvisoryRow key={`${row.id}-${row.package}-${row.version}`} row={row} osv={osv} />
            ))}
          </ListBody>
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
              advisory data from <code data-verbatim>{report.source}</code>.
            </>
          )}
        </span>
      </p>
    </div>
  )
}
