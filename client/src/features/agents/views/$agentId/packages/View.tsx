import { memo, useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { PackageIcon } from 'lucide-react'

import { usePatchFeature } from '@/features/patch/enabled'
import { agentInventoryQuery } from '@/features/patch/queries'
import { useDebouncedValueWithStatus } from '@/hooks/use-debounced-value'
import { NotFound } from '@/pages/NotFound'
import { useAgentId } from '../agent'
import { ListBody, ListCard, ListSearch } from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { Pagination } from '@/components/Pagination'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import type { InstalledPackage } from '@/lib/api/types'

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

// One inventory row, memoised on the row object. React Query's structural
// sharing keeps each package the same object for as long as the inventory is
// unchanged, so this only renders when its own package arrives. The reason is
// the search box: `search` is state on the page and moves on every keystroke,
// ahead of the debounce, and without this each keystroke re-rendered all fifty
// rows on the page - a HintTooltip and its Radix tree among them - to draw the
// same packages they already showed.
const PackageRow = memo(function PackageRow({ installed }: { installed: InstalledPackage }) {
  return (
    <TableRow>
      {/* RowFill's geometry minus its `max-w-0` and its `truncate`,
          on the column the reader came here to scan. `w-full` is the
          half that earns its keep: it makes this the column that
          absorbs the table's spare width, so on a laptop the versions
          and ecosystems sit where they do on every other list.
          `max-w-0 truncate` is the half that had to go. It was a
          RowFill, and in the 560 render it clipped the names it was
          protecting: max-w-0 leaves this column the *leftover* after
          the other two take their content widths, and the version
          beside it is an opaque token whose min-content is ~290px of
          a 512px card, so the names arrived as "linux-image-6.1…",
          "openjdk-17-jre…", "python3-googl…" - five of nine cut, with
          no tooltip and no second copy to read them from, which is
          exactly the clipping §4 rules out. A `min-w-*` floor under
          the truncate was tried and rendered worse: it pushed the
          table's minimum past the card and clipped the ecosystem
          column instead ("Debi", "Ubur", "Rock").
          A package name is a structured identifier, so §4's treatment
          is `break-words`, and at 560 it wraps at its own hyphens -
          every name, version and ecosystem whole, inside the card,
          nothing truncated and no sideways scroll. On the desktop
          render it is indistinguishable from the truncating version,
          because at that width nothing has to wrap. */}
      <TableCell className="w-full whitespace-normal break-words font-medium">
        {installed.package}
      </TableCell>
      {/* tabular-nums on top of the mono face: this tab is reached
          from a page that polls, and a version column whose digits
          change width shifts every row under the reader.

          The wrapping is the §4 treatment for an opaque token, and it
          is here because of what the narrow render showed. A version
          is unbreakable data (`1:2.0.0+git20240521.1a2b3c4d-0ubuntu1~22.04.2`
          is a real one), and TableCell's default `whitespace-nowrap`
          made this column's min-content its full 45 characters. In
          auto table layout that is a floor no squeeze can go under,
          so at a 560px container the table's minimum was wider than
          the card: the names were cut to six characters - "linux-…",
          "libreo…", "grafa…", on the one column the reader came here
          to scan - and the ecosystem column was pushed past the
          card's edge and read "Debian:1", "Rocky Li". With the column
          shrinkable, the same render fits inside the card with every
          ecosystem whole and only the two widest versions wrapping to
          a second line.

          `break-words` rather than `break-all` or `wrap-anywhere`:
          both of those set min-content to one character, and rendered
          at 560 that is worse than the bug - the column collapsed to
          six characters and every version became a four-line stack,
          which is §3's audit-page failure. break-words breaks only a
          token that genuinely cannot fit, and a dpkg or rpm version
          breaks at its own hyphens long before it has to.

          A `max-w-*` cap is not the lever here, though §4 pairs one
          with break-words elsewhere: a table column is never narrower
          than its min-content, so a max-width below that is simply
          ignored (rendered, and it was). What shrinks the column is
          the min-content itself.

          `min-w-52` is §8's half of the same rule, and the desktop
          render is what found it missing: the name cell's `w-full`
          makes this the column that is served *last*, so with the
          fill taking every spare pixel this column got its
          min-content and nothing more - 96px, eight characters short
          of a normal kernel version. `linux-image-6.8.0-45-generic
          6.8.0-45.45~24.04.1` therefore came out as `6.8.0-` over
          `45.45~24.04.1` while the seven rows above it were one line
          each and 680px of the name column sat empty: §8.1, a typical
          value wrapping with the width to spare right beside it. The
          floor is 13rem because a 19-character version needs ~146px
          inside px-4's 28.8, measured off this render rather than
          counted. It costs the name column nothing at any desktop
          width (the fill has that 680px to give) and the two longest
          real versions still wrap, which is the fallback and not the
          default. Not `whitespace-nowrap`, which is what the
          paragraph above rules out: a floor can be squeezed past, a
          min-content cannot. */}
      <TableCell className="min-w-52 whitespace-normal break-words font-mono text-ui tabular-nums">
        {installed.version}
      </TableCell>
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
  )
})

// Below every hook, not beside the others: an early return above a useMemo is a
// conditional hook. The tab is hidden when the feature is off, so this is for
// the bookmark and the typed URL - /agents/{id}/inventory 404s without it, and
// "not found" is a truer answer than an empty package list.
export function View() {
  const agentId = useAgentId()
  // isPending, not v5's isLoading. `isLoading` is `isPending && isFetching`, so
  // it is false for a first load that has no data and is not currently in flight
  // - a read React Query has paused because the browser is offline, or one whose
  // retry is waiting out its backoff. This page then fell through to the empty
  // branch and told the operator this host has never been inventoried, on the
  // evidence of a request that had not been sent yet.
  const inventory = useQuery(agentInventoryQuery(agentId))
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const patch = usePatchFeature()

  // Debounced, and the reason is not the one §1 usually gives. The query key is
  // `patchKeys.inventory(agentId)` and the filter is applied in the browser, so
  // typing re-keys nothing and there is no skeleton to bridge -
  // `placeholderData: (previous) => previous` here would be a no-op that reads
  // like a guarantee (features/agents/queries.ts makes the same call for the
  // fleet list). What the debounce is actually for is the filter's own cost: this
  // is the one list in the console measured in thousands of rows, and scanning
  // all of them plus a re-render on every keystroke is what makes a well-managed
  // host the slowest tab in the app. The pause is short enough to feel like
  // typing and long enough to coalesce a word.
  //
  // The stale flag rides along so the pager can say the range it shows is behind
  // the filter that is typed, which is §1's background-activity marker: during
  // those milliseconds `isFetching` is false and the table is answering a
  // question the operator has already typed past.
  const [wanted, filtering] = useDebouncedValueWithStatus(search.trim().toLowerCase(), 150)

  const total = inventory.data?.length ?? 0
  // The lowercased haystack, built once per inventory rather than once per
  // filter. The scan below used to call toLowerCase on both fields of every
  // row each time the debounced filter moved: two thousand rows is four
  // thousand fresh strings per word typed, all of them identical to the last
  // word's, and that allocation was most of the filter's cost. The cache keeps
  // `inventory.data` the same array until the inventory is re-collected, so
  // this runs once per search and the per-keystroke work is the `includes`
  // alone. Keyed on whether there is a filter at all, so a tab opened only to
  // page through the list never builds it.
  const searching = wanted !== ''
  const haystack = useMemo(
    () =>
      searching
        ? (inventory.data ?? []).map((installed) => ({
            installed,
            name: installed.package.toLowerCase(),
            version: installed.version.toLowerCase(),
          }))
        : [],
    [inventory.data, searching],
  )
  // Memoised on the query's own array identity, which the cache keeps stable
  // between renders, so the scan runs when the data or the filter moves and not
  // on every poll tick of a neighbouring query.
  const shown = useMemo(() => {
    if (!searching) return inventory.data ?? []
    const matched: InstalledPackage[] = []
    for (const entry of haystack) {
      if (entry.name.includes(wanted) || entry.version.includes(wanted)) {
        matched.push(entry.installed)
      }
    }
    return matched
  }, [inventory.data, haystack, searching, wanted])

  // A filter that leaves three matches means something different on page four,
  // so narrowing the list returns to its start.
  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const pageRows = shown.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)

  if (!patch.resolved) return null
  if (!patch.enabled) return <NotFound />

  return (
    <div>
      <p className="mb-3 max-w-3xl text-ui text-muted-foreground">
        the packages this host reported installed, from its last <code>query packages</code>. it is
        a collected answer rather than a live one: run{' '}
        <code className="break-words">konfig run --agent {agentId} query packages</code> to refresh
        it, or put it on a schedule.
      </p>

      {total > 0 && (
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
        <Table stickyHeader regionLabel="installed packages">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>package</TableHead>
              <TableHead>version</TableHead>
              <TableHead>ecosystem</TableHead>
            </TableRow>
          </TableHeader>
          {/* ListBody rather than the four conditions this page used to re-type
              above its rows, and the order is the point: a failed fetch reached
              the empty branch and rendered "no inventory collected", which tells
              an operator to go and collect one when what actually happened is
              that the controlplane did not answer. The primitive resolves all
              five states once and carries the tbody's aria-busy with them.
              Inside the table rather than in place of the page, which the
              hand-rolled version already had right: an early return took the
              description, the search box and the table header with it, so a blip
              rearranged the tab instead of reporting on one row of it. */}
          <ListBody
            state={inventory}
            rows={shown.length}
            filtered={wanted !== ''}
            colSpan={COLUMNS}
            subject="packages"
            label="packages"
            empty={{
              icon: PackageIcon,
              title: 'no inventory collected',
              hint: (
                <>
                  nothing has asked this host what it has installed yet. an inventory is what the{' '}
                  <Link to="/patch" className="underline underline-offset-4">
                    patch page
                  </Link>{' '}
                  matches advisories against.
                </>
              ),
            }}
          >
            {pageRows.map((installed) => (
              <PackageRow
                key={`${installed.ecosystem}/${installed.package}@${installed.version}`}
                installed={installed}
              />
            ))}
          </ListBody>
        </Table>
      </ListCard>

      {/* The shared pager states the range and the total, so the hand-written
          count line below it only survives for the case the pager hides itself
          in: a filtered list short enough to fit on one page, where "3 of 2000"
          is the fact the reader wants. It also no longer says "package(s)". */}
      <Pagination
        page={safePage}
        limit={PAGE_SIZE}
        total={shown.length}
        onPageChange={setPage}
        busy={filtering}
      />

      {shown.length !== total && shown.length <= PAGE_SIZE && (
        <p className="mt-2 text-ui tabular-nums text-muted-foreground">
          {shown.length} of {total} packages
        </p>
      )}
    </div>
  )
}
