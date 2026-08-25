import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { BugIcon, InfoIcon } from 'lucide-react'

import { vulnerabilitiesQuery } from '../queries'
import { cveOf, severityRank } from '../posture'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'

// What advisory data says about the packages the fleet reported holding.
//
// The panel's job is as much about what it refuses to imply as what it shows.
// Three different situations render as an empty list - lookup not configured, no
// host has reported an inventory, and a fleet with nothing known against it - and
// only the last is good news, so each says which one it is. Anything relayed
// names its source, because a verdict from an external database must never read
// as konfig's own.

function SeverityBadge({ severity }: { severity: string }) {
  if (!severity) return <span className="text-muted-foreground/60">—</span>

  const rank = severityRank(severity)
  const className =
    rank >= 3
      ? 'bg-destructive/10 text-destructive'
      : rank === 2
        ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
        : 'bg-muted text-muted-foreground'

  return (
    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${className}`}>
      {severity.toLowerCase()}
    </span>
  )
}

// A stated note rather than an empty table. Which of the three cases the reader
// is looking at is the most useful thing this panel can say when it has no rows.
function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 px-4 py-6 text-sm text-muted-foreground">
      <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <p className="max-w-2xl">{children}</p>
    </div>
  )
}

export function Vulnerabilities() {
  const [search, setSearch] = useState('')
  const { data: report, isLoading, isError } = useQuery(vulnerabilitiesQuery())

  const wanted = search.trim().toUpperCase()
  const rows = (report?.vulnerabilities ?? []).filter((row) => {
    if (!wanted) return true
    return (
      row.id.toUpperCase().includes(wanted) ||
      row.package.toUpperCase().includes(wanted) ||
      (row.aliases ?? []).some((alias) => alias.toUpperCase().includes(wanted))
    )
  })

  return (
    <div className="mb-4">
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium">known advisories</h2>
        {report?.source && (
          // Named, always. A relayed verdict that looks like konfig's own is the
          // one thing this panel must not do.
          <span className="text-xs text-muted-foreground">
            advisory data from <code>{report.source}</code>
          </span>
        )}
      </div>

      <Card className="overflow-hidden p-0">
        {isLoading && (
          <div className="space-y-2 p-4">
            <Skeleton className="h-6" />
            <Skeleton className="h-6" />
          </div>
        )}

        {isError && (
          <Note>
            the request for advisory data failed, so this is not a statement about the fleet&rsquo;s
            exposure.
          </Note>
        )}

        {!isLoading && !isError && report && (
          <>
            {/* Coverage first, whether or not lookup is on: "nine of a thousand
                hosts have ever reported an inventory" is the sentence that decides
                how much anything below is worth. */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {report.inventoried_hosts} of {report.total_hosts} host(s) have reported an
                inventory
              </span>
              {report.oldest_collected && (
                <span>oldest collected {new Date(report.oldest_collected).toLocaleString()}</span>
              )}
              {report.inventoried_hosts < report.total_hosts && (
                <span className="text-amber-600 dark:text-amber-400">
                  {report.total_hosts - report.inventoried_hosts} host(s) are not covered below
                </span>
              )}
            </div>

            {!report.enabled && (
              <Note>
                advisory lookup is not configured, so this is <strong>no answer</strong> rather than
                a clean fleet. set <code>KONFIG_ADVISORIES_ENABLED=true</code> on the control plane
                to turn it on — note that doing so sends the fleet&rsquo;s package names and
                versions to the advisory service.
              </Note>
            )}

            {report.enabled && report.error && <Note>lookup incomplete: {report.error}</Note>}

            {report.enabled && !report.error && report.inventoried_hosts === 0 && (
              <Note>
                no host has reported a package inventory yet, so there is nothing to match. collect
                one with <code>konfig run query packages</code>, or put it on a{' '}
                <Link to="/automation" className="underline underline-offset-4">
                  schedule
                </Link>
                .
              </Note>
            )}

            {report.enabled &&
              !report.error &&
              report.inventoried_hosts > 0 &&
              rows.length === 0 && (
                <Note>
                  {search
                    ? 'nothing matches that search.'
                    : 'nothing known against the packages the reporting hosts hold.'}
                </Note>
              )}

            {(report.vulnerabilities ?? []).length > 0 && (
              <>
                <div className="border-b px-4 py-2">
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="search by CVE, advisory, or package"
                    className="h-8 max-w-sm"
                    aria-label="search advisories"
                  />
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/40 text-left text-[11px] uppercase tracking-wider text-muted-foreground">
                        <th className="px-4 py-2 font-normal">advisory</th>
                        <th className="px-4 py-2 font-normal">severity</th>
                        <th className="px-4 py-2 font-normal">package</th>
                        <th className="px-4 py-2 font-normal">version</th>
                        <th className="px-4 py-2 font-normal">hosts</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((row) => (
                        <tr
                          key={`${row.id}-${row.package}-${row.version}`}
                          className="border-b last:border-b-0 align-top"
                        >
                          <td className="px-4 py-2">
                            <div className="font-medium">{row.id}</div>
                            {/* The CVE beside the database's own id: a CVE number
                                is what an operator has in hand, a DSA is what the
                                database calls it. */}
                            {cveOf(row.aliases) && cveOf(row.aliases) !== row.id && (
                              <div className="text-xs text-muted-foreground">
                                {cveOf(row.aliases)}
                              </div>
                            )}
                            {row.summary && (
                              <div className="mt-0.5 max-w-md text-xs text-muted-foreground">
                                {row.summary}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2">
                            <SeverityBadge severity={row.severity ?? ''} />
                          </td>
                          <td className="px-4 py-2">{row.package}</td>
                          <td className="px-4 py-2 font-mono text-xs">{row.version}</td>
                          <td className="px-4 py-2">
                            {/* The hosts are the answer, so they are links rather
                                than a count an operator has to go and resolve. */}
                            <div className="flex flex-wrap gap-x-2 gap-y-0.5">
                              {row.agents.map((agent) => (
                                <Link
                                  key={agent}
                                  to="/agents/$agentId"
                                  params={{ agentId: agent }}
                                  className="text-xs underline underline-offset-4 hover:text-foreground"
                                >
                                  {agent}
                                </Link>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </Card>

      <p className="mt-1.5 flex items-start gap-1.5 text-xs text-muted-foreground">
        <BugIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {/* The roadmap's own position, on the page rather than only in a comment:
            konfig reports exposure, it does not audit. */}
        konfig reports exposure from what hosts said they have installed. it is advisory data
        relayed, not a scanner: a package a distribution has patched without changing its version,
        and anything installed outside the package manager, are outside what this can see.
      </p>
    </div>
  )
}
