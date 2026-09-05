import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { PackageIcon } from 'lucide-react'

import { usePatchFeature } from '@/features/patch/enabled'
import { agentInventoryQuery } from '@/features/patch/queries'
import { NotFound } from '@/pages/NotFound'
import { useAgentId } from '../agent'
import { ListCard, ListEmpty, ListLoading, ListNoMatches, ListSearch } from '@/components/List'
import { Card } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

// What this host actually holds, beside the `state` tab's what it is *told* to
// hold. The two are the same question asked from opposite ends, which is why
// this is a tab rather than a panel somewhere: the declared state is short and
// authored, an inventory is two thousand rows the host reported.
//
// It is only ever as fresh as the last `query packages`, and it says so. An
// inventory is collected, not streamed - there is no background job filling this
// in - so a tab that silently showed a month-old list as the truth would be worse
// than one that showed nothing.

const COLUMNS = 3

export function View() {
  const agentId = useAgentId()
  const { data, isLoading, isError } = useQuery(agentInventoryQuery(agentId))
  const [search, setSearch] = useState('')
  const patch = usePatchFeature()

  const packages = useMemo(() => data ?? [], [data])
  const wanted = search.trim().toLowerCase()
  const rows = wanted
    ? packages.filter(
        (installed) =>
          installed.package.toLowerCase().includes(wanted) ||
          installed.version.toLowerCase().includes(wanted),
      )
    : packages

  // Below every hook, not beside the others: an early return above a useMemo is
  // a conditional hook. The tab is hidden when the feature is off, so this is for
  // the bookmark and the typed URL - /agents/{id}/inventory 404s without it, and
  // "not found" is a truer answer than an empty package list.
  if (!patch.resolved) return null
  if (!patch.enabled) return <NotFound />

  if (isError) {
    return (
      <Card className="py-10 text-center text-sm text-muted-foreground">
        could not load this agent&rsquo;s inventory; the request to the controlplane failed.
      </Card>
    )
  }

  return (
    <div>
      <p className="mb-3 max-w-3xl text-[13px] text-muted-foreground">
        the packages this host reported installed, from its last <code>query packages</code>. it is
        a collected answer rather than a live one: run{' '}
        <code>konfig run --agent {agentId} query packages</code> to refresh it, or put it on a
        schedule.
      </p>

      {packages.length > 0 && (
        <ListSearch value={search} onChange={setSearch} placeholder="search packages" />
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>package</TableHead>
              <TableHead>version</TableHead>
              <TableHead>ecosystem</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}
            {!isLoading && packages.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={PackageIcon}
                title="no inventory collected"
                hint={
                  <>
                    nothing has asked this host what it has installed yet. an inventory is what the{' '}
                    <Link to="/patch" className="underline underline-offset-4">
                      patch page
                    </Link>{' '}
                    matches advisories against.
                  </>
                }
              />
            )}
            {!isLoading && packages.length > 0 && rows.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="packages" />
            )}
            {!isLoading &&
              rows.map((installed) => (
                <TableRow key={`${installed.package}-${installed.version}`}>
                  <TableCell className="font-medium">{installed.package}</TableCell>
                  <TableCell className="font-mono text-xs">{installed.version}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {/* Stated rather than blank: an empty ecosystem is exactly why
                        this package can never appear in an advisory answer, and a
                        blank cell reads as a rendering bug instead of a fact. */}
                    {installed.ecosystem || (
                      <span
                        className="text-muted-foreground/60"
                        title="konfig has no advisory ecosystem mapping for this host's distribution, so this package cannot be matched"
                      >
                        unmapped
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </ListCard>

      {packages.length > 0 && (
        <p className="mt-2 text-xs tabular-nums text-muted-foreground">
          {rows.length === packages.length
            ? `${packages.length} package(s)`
            : `${rows.length} of ${packages.length} package(s)`}
        </p>
      )}
    </div>
  )
}
