import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { PackageIcon } from 'lucide-react'

import { usePatchFeature } from '@/features/patch/enabled'
import { agentInventoryQuery } from '@/features/patch/queries'
import { NotFound } from '@/pages/NotFound'
import { useAgentId } from '../agent'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
} from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { Pagination } from '@/components/Pagination'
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

// An inventory is up to a couple of thousand rows, and every one of them used to
// mount at once - a tab that hangs the browser on a well-managed host, next to a
// sibling tasks tab that pages at fifteen. Larger than that page because these
// rows are one line each and the reason to be here is usually to scan for a
// package name.
const PAGE_SIZE = 50

// Below every hook, not beside the others: an early return above a useMemo is a
// conditional hook. The tab is hidden when the feature is off, so this is for
// the bookmark and the typed URL - /agents/{id}/inventory 404s without it, and
// "not found" is a truer answer than an empty package list.
export function View() {
  const agentId = useAgentId()
  const { data, isLoading, isError } = useQuery(agentInventoryQuery(agentId))
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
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

  // A filter that leaves three matches means something different on page four,
  // so narrowing the list returns to its start.
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageRows = rows.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)

  if (!patch.resolved) return null
  if (!patch.enabled) return <NotFound />

  return (
    <div>
      <p className="mb-3 max-w-3xl text-ui text-muted-foreground">
        the packages this host reported installed, from its last <code>query packages</code>. it is
        a collected answer rather than a live one: run{' '}
        <code>konfig run --agent {agentId} query packages</code> to refresh it, or put it on a
        schedule.
      </p>

      {packages.length > 0 && (
        <ListSearch
          value={search}
          onChange={(value) => {
            setSearch(value)
            setPage(0)
          }}
          placeholder="search packages"
        />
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
            {/* Inside the table rather than in place of the page. The failure
                used to early-return a bare card, taking the description, the
                search box and the table's own header with it - so a blip
                rearranged the tab instead of reporting on one row of it, and
                the operator lost the sentence explaining that an inventory is
                collected rather than live. */}
            {!isLoading && isError && <ListError colSpan={COLUMNS} subject="packages" />}
            {!isLoading && !isError && packages.length === 0 && (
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
            {!isLoading && !isError && packages.length > 0 && rows.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="packages" />
            )}
            {!isLoading &&
              pageRows.map((installed) => (
                <TableRow key={`${installed.package}-${installed.version}`}>
                  <TableCell className="font-medium">{installed.package}</TableCell>
                  <TableCell className="font-mono text-ui">{installed.version}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {/* Stated rather than blank: an empty ecosystem is exactly why
                        this package can never appear in an advisory answer, and a
                        blank cell reads as a rendering bug instead of a fact. */}
                    {/* Full muted foreground, not /60: muted-on-muted falls
                        under 4.5:1 in the light theme, and this word is the
                        cell's whole content. The explanation moves off a native
                        `title`, which no keyboard or touch user could reach. */}
                    {installed.ecosystem || (
                      <HintTooltip hint="konfig has no advisory ecosystem mapping for this host's distribution, so this package cannot be matched">
                        unmapped
                      </HintTooltip>
                    )}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </ListCard>

      {/* The shared pager states the range and the total, so the hand-written
          count line below it only survives for the case the pager hides itself
          in: a filtered list short enough to fit on one page, where "3 of 2000"
          is the fact the reader wants. It also no longer says "package(s)". */}
      <Pagination page={safePage} limit={PAGE_SIZE} total={rows.length} onPageChange={setPage} />

      {rows.length !== packages.length && rows.length <= PAGE_SIZE && (
        <p className="mt-2 text-ui tabular-nums text-muted-foreground">
          {rows.length} of {packages.length} packages
        </p>
      )}
    </div>
  )
}
