import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, PackageIcon } from 'lucide-react'

import { usePatchFeature } from '@/features/patch/enabled'
import { agentInventoryQuery } from '@/features/patch/queries'
import { agentStateQuery } from '@/features/agents/queries'
import { NotFound } from '@/pages/NotFound'
import { useAgentId } from '../agent'
import { TabHeader } from '../TabHeader'
import { ListCard, ListEmpty, ListLoading, ListNoMatches, ListSearch } from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { Pagination } from '@/components/Pagination'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
//
// The two tabs now compare notes, which is the thing they were put beside each
// other to do and neither did. The state tab rendered `nginx` badged
// `pinned 1.2.3`, this tab rendered `nginx 1.2.1`, and the comparison - the
// single most valuable answer these two pages hold between them - was left to
// the operator's memory across a tab switch and two thousand rows.

const COLUMNS = 4

// An inventory is up to a couple of thousand rows, and every one of them used to
// mount at once - a tab that hangs the browser on a well-managed host, next to a
// sibling tasks tab that pages at fifteen. Larger than that page because these
// rows are one line each and the reason to be here is usually to scan for a
// package name.
const PAGE_SIZE = 50

// What the desired state says about one installed package: nothing, a plain
// declaration, a pin that disagrees with what is installed, or a declaration
// that it should not be here at all.
type Declared = 'undeclared' | 'declared' | 'drifting' | 'absent'

// Which rows the toggle above the table is showing.
type Scope = 'all' | 'declared' | 'drifting'

// The declared state indexed by package name.
//
// Names, not ids: an inventory row carries an ecosystem and a version and no
// notion of a resource id, while a `package` resource is named by the package it
// manages. Lower-cased on both sides because a declaration is authored by hand
// and an inventory is reported by the host's package manager, and the two
// disagree about case often enough to matter.
function declaredByName(
  packages: { name: string; ensure: string; version?: string }[] | undefined,
): Map<string, { ensure: string; version?: string }> {
  const map = new Map<string, { ensure: string; version?: string }>()
  for (const declared of packages ?? []) {
    map.set(declared.name.trim().toLowerCase(), {
      ensure: declared.ensure,
      version: declared.version,
    })
  }
  return map
}

function classify(
  declared: { ensure: string; version?: string } | undefined,
  installed: string,
): Declared {
  if (!declared) return 'undeclared'
  if (declared.ensure === 'absent') return 'absent'
  // A pin is the only declaration that can disagree with an inventory: "ensure
  // present" is satisfied by whatever version is there, and saying otherwise
  // would flag every unpinned package on the host as drift.
  if (declared.version && declared.version !== installed) return 'drifting'
  return 'declared'
}

// The declared column's cell. `undeclared` renders nothing rather than a grey
// "-": on a well-managed host most of two thousand rows are undeclared, and a
// badge on every one of them would bury the handful that are not.
function DeclaredCell({
  state,
  declared,
}: {
  state: Declared
  declared: { ensure: string; version?: string } | undefined
}) {
  if (state === 'undeclared') return null

  if (state === 'drifting') {
    return (
      <HintTooltip
        underline={false}
        hint={`the desired state pins this package at ${declared?.version}, and the host reported a different version. the next converge will move it.`}
      >
        <Badge variant="warning">pinned {declared?.version}</Badge>
      </HintTooltip>
    )
  }

  if (state === 'absent') {
    return (
      <HintTooltip
        underline={false}
        hint="the desired state declares this package absent, and the host still reports it installed."
      >
        <Badge variant="error">should be absent</Badge>
      </HintTooltip>
    )
  }

  return <Badge variant="outline">declared</Badge>
}

// Below every hook, not beside the others: an early return above a useMemo is a
// conditional hook. The tab is hidden when the feature is off, so this is for
// the bookmark and the typed URL - /agents/{id}/inventory 404s without it, and
// "not found" is a truer answer than an empty package list.
export function View() {
  const agentId = useAgentId()
  const { data, isLoading, isError } = useQuery(agentInventoryQuery(agentId))
  // The declared side of the comparison. Already in cache whenever the state tab
  // has been open, and cheap when it has not: one document, not an inventory.
  const { data: state } = useQuery(agentStateQuery(agentId))
  const [search, setSearch] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [page, setPage] = useState(0)
  const patch = usePatchFeature()

  const packages = useMemo(() => data ?? [], [data])
  const declared = useMemo(() => declaredByName(state?.packages), [state])

  // The installed list decorated with what the state says about each row, once,
  // so the filter and the table read the same answer.
  const decorated = useMemo(
    () =>
      packages.map((installed) => {
        const match = declared.get(installed.package.trim().toLowerCase())
        return { installed, declared: match, state: classify(match, installed.version) }
      }),
    [packages, declared],
  )

  const declaredCount = decorated.filter((row) => row.state !== 'undeclared').length
  const driftingCount = decorated.filter(
    (row) => row.state === 'drifting' || row.state === 'absent',
  ).length

  const wanted = search.trim().toLowerCase()
  const rows = decorated.filter((row) => {
    if (scope === 'declared' && row.state === 'undeclared') return false
    if (scope === 'drifting' && row.state !== 'drifting' && row.state !== 'absent') return false
    if (!wanted) return true
    return (
      row.installed.package.toLowerCase().includes(wanted) ||
      row.installed.version.toLowerCase().includes(wanted) ||
      // The ecosystem is a rendered column, so it is searchable. Typing
      // "Debian:12" - the string the patch page and every advisory use - returned
      // nothing at all before.
      row.installed.ecosystem.toLowerCase().includes(wanted)
    )
  })

  // A filter that leaves three matches means something different on page four,
  // so narrowing the list returns to its start.
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageRows = rows.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)

  // A failed refetch over good cached rows is not an empty inventory, and the
  // error row used to render *above* two thousand of them: the table read
  // "packages could not be loaded" with the packages listed underneath it. The
  // tasks tab has this right one file over (`isError && history.length === 0`).
  const loadFailed = isError && packages.length === 0
  const refreshFailed = isError && packages.length > 0

  const narrow = (next: Scope) => {
    setScope(next)
    setPage(0)
  }

  if (!patch.resolved) return null
  if (!patch.enabled) return <NotFound />

  return (
    <div>
      <TabHeader
        title="installed packages"
        description={
          <>
            the packages this host reported installed, from its last <code>query packages</code>. it
            is a collected answer rather than a live one: run{' '}
            <code>konfig run --agent {agentId} query packages</code> to refresh it, or put it on a
            schedule.
            {declaredCount > 0 && (
              <>
                {' '}
                {declaredCount} of them {declaredCount === 1 ? 'is' : 'are'} declared in this
                agent&apos;s desired state.
              </>
            )}
          </>
        }
      />

      {/* A background failure is reported beside the description rather than in
          place of the rows it did not manage to replace. */}
      {refreshFailed && (
        <p className="mb-3 flex items-center gap-1.5 text-ui text-muted-foreground">
          <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-warning" />
          the last refresh failed; these rows are from the previous one.
        </p>
      )}

      {/* Always rendered. Gating it on `packages.length > 0` meant the search
          bar popped into existence when the fetch landed and pushed the whole
          table down; a box that filters nothing yet is a smaller lie than a
          page that rearranges itself. */}
      <ListSearch
        value={search}
        onChange={(value) => {
          setSearch(value)
          setPage(0)
        }}
        placeholder="search by package, version or ecosystem"
      >
        {/* The cross-reference is only useful if it can be isolated: on a host
            with two thousand packages, "which of these does konfig actually
            manage" and "which of those disagree" are the two questions worth
            asking, and neither was reachable by scrolling. */}
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant={scope === 'all' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={scope === 'all'}
            onClick={() => narrow('all')}
          >
            all
          </Button>
          <Button
            variant={scope === 'declared' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={scope === 'declared'}
            disabled={declaredCount === 0}
            onClick={() => narrow('declared')}
          >
            declared
            <span className="tabular-nums text-muted-foreground">{declaredCount}</span>
          </Button>
          <Button
            variant={scope === 'drifting' ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={scope === 'drifting'}
            disabled={driftingCount === 0}
            onClick={() => narrow('drifting')}
          >
            drifting
            <span className="tabular-nums text-muted-foreground">{driftingCount}</span>
          </Button>
        </div>
      </ListSearch>

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>package</TableHead>
              <TableHead>version</TableHead>
              <TableHead>ecosystem</TableHead>
              <TableHead>declared</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}
            {/* Inside the table rather than in place of the page. The failure
                used to early-return a bare card, taking the description, the
                search box and the table's own header with it - so a blip
                rearranged the tab instead of reporting on one row of it, and
                the operator lost the sentence explaining that an inventory is
                collected rather than live.

                ListEmpty with tone="error", the same block the tasks tab uses
                for the same event: the two adjacent tabs were rendering one
                outage as a one-line centred table row and as a full empty
                state, and spelling "control plane" two different ways while
                they did it. */}
            {!isLoading && loadFailed && (
              <ListEmpty
                colSpan={COLUMNS}
                tone="error"
                icon={AlertTriangle}
                title="could not load the inventory"
                hint="the request for this agent's packages failed; the controlplane may be unreachable."
              />
            )}
            {!isLoading && !loadFailed && packages.length === 0 && (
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
            {!isLoading && !loadFailed && packages.length > 0 && rows.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="packages" />
            )}
            {!isLoading &&
              pageRows.map((row) => (
                // Keyed on all three columns: `package-version` alone is not
                // unique, since an RPM host legitimately holds `glibc 2.34` for
                // both x86_64 and i686, and React mis-reconciles the pair across
                // pages.
                <TableRow
                  key={`${row.installed.ecosystem}-${row.installed.package}-${row.installed.version}`}
                >
                  <TableCell className="font-medium">{row.installed.package}</TableCell>
                  <TableCell className="font-mono text-ui">{row.installed.version}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {/* Stated rather than blank: an empty ecosystem is exactly why
                        this package can never appear in an advisory answer, and a
                        blank cell reads as a rendering bug instead of a fact. */}
                    {/* Full muted foreground, not /60: muted-on-muted falls
                        under 4.5:1 in the light theme, and this word is the
                        cell's whole content. The explanation moves off a native
                        `title`, which no keyboard or touch user could reach. */}
                    {row.installed.ecosystem || (
                      <HintTooltip hint="konfig has no advisory ecosystem mapping for this host's distribution, so this package cannot be matched">
                        unmapped
                      </HintTooltip>
                    )}
                  </TableCell>
                  <TableCell>
                    <DeclaredCell state={row.state} declared={row.declared} />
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
