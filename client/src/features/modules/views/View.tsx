import { memo, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Package } from 'lucide-react'
import type { Module, Profile } from '@/lib/api/types'
import { modulesQuery } from '@/features/modules/queries'
import { profilesQuery } from '@/features/profiles/queries'
import { isRequired } from '@/features/modules/parameters'
import { cn } from '@/lib/utils'
import { useDebouncedValueWithStatus } from '@/hooks/use-debounced-value'
import { PageHeader } from '@/components/PageHeader'
import { ConfigFlow } from '@/components/ConfigFlow'
import { DateTooltip } from '@/components/DateTooltip'
import { subtextClass } from '@/components/typography'
import { ListBody, ListCard, ListSearch, RowChevron, RowLink, RowName } from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 6

// Stable empty lists. `modules ?? []` inside the component builds a fresh array
// on every render, which is a new identity in the memo's dependencies below - so
// the whole derivation would re-run on every keystroke of the search box, which
// is the one thing the memo exists to stop.
const NO_MODULES: Module[] = []
const NO_PROFILES: Profile[] = []

// How many profiles include each module, and how much of its contract an
// include has to fill in: the two facts that say whether a declared module is
// doing anything at all.
export function View() {
  const [search, setSearch] = useState('')
  // Debounced, and the reason is not a request: this page filters the list it
  // already holds, so there is no query keyed on the text and nothing to
  // placeholder. What the pause buys is the table - a keystroke that re-filters
  // is a keystroke that re-renders every row, tooltip triggers included - and
  // the hook rather than a bespoke timer because a bespoke one is how a live
  // setTimeout per keystroke gets left behind on unmount. The input itself is
  // not debounced, so typing stays immediate.
  const [query, filtering] = useDebouncedValueWithStatus(search.trim().toLowerCase(), 300)
  const { data: modules, isPending, isError, refetch, isFetching } = useQuery(modulesQuery())
  // isSuccess, not `!!profiles`: `data === undefined` is what a failed fetch
  // looks like too, so "how many profiles include this" would report a dash for
  // a controlplane that had stopped answering and for one that had not answered
  // yet - two different things an operator needs told apart.
  const {
    data: profiles,
    isSuccess: profilesKnown,
    isError: profilesFailed,
  } = useQuery(profilesQuery())

  const all = modules ?? NO_MODULES
  const including = profiles ?? NO_PROFILES

  // Every derived fact a row needs, computed once per list rather than once per
  // render: the usage map walks every include of every profile, and `haystack`
  // lowercases every parameter name of every module, both of which used to
  // happen inside the filter and therefore once per keystroke.
  const rows = useMemo(() => {
    const usage = new Map<string, number>()
    for (const profile of including) {
      for (const include of profile.includes ?? []) {
        usage.set(include.module, (usage.get(include.module) ?? 0) + 1)
      }
    }

    return all.map((module) => {
      const params = module.parameters ?? []
      const names = params.map((p) => p.name)
      return {
        module,
        names,
        // Joined here rather than in the row, which used to join the same list
        // twice per render (once for the cell, once for its hint).
        joined: names.join(', '),
        required: params.filter(isRequired).length,
        used: usage.get(module.name) ?? 0,
        haystack: [module.name, ...names].join(' ').toLowerCase(),
      }
    })
  }, [all, including])

  const shown = useMemo(
    () => (query === '' ? rows : rows.filter((row) => row.haystack.includes(query))),
    [rows, query],
  )

  return (
    <div>
      <PageHeader
        title="modules"
        count={all.length}
        description="reusable, parameterized config bundles included into profiles. managed as code in your git source."
      />

      {/* Where a module sits in the model it shares with profiles and values.
          The three are separate pages and one mechanism, so each of them draws
          the same chain from its own position. */}
      <ConfigFlow subject="modules" className="mb-6" />

      {/* Rendered while the list is still loading as well as once it has
          arrived: gated on `all.length` alone, the bar appeared with the data
          and pushed the whole card down a row on first paint. Still hidden for a
          list that is genuinely empty or failed, where there is nothing to
          search. */}
      {(isPending || all.length > 0) && (
        <ListSearch
          value={search}
          onChange={setSearch}
          placeholder="search modules by name or parameter"
        >
          {/* The pause between the last keystroke and the table catching up,
              said out loud. Not "loading": nothing is being fetched, and the
              rows on screen are the previous filter's. */}
          {filtering && (
            <span role="status" className={subtextClass}>
              filtering…
            </span>
          )}
        </ListSearch>
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>parameters</TableHead>
              <TableHead className="text-right">required</TableHead>
              <TableHead className="text-right">used by</TableHead>
              <TableHead>updated</TableHead>
              {/* The chevron column carries no data, so it announces nothing. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          {/* ListBody rather than the four conditions this page used to spell
              out above its rows, one of which was branching on v5's `isLoading`
              - `isPending && isFetching`, false for a first load that is paused
              or inside a retry backoff, so an offline browser walked past the
              skeleton straight into "no modules yet". The order of the branches
              is the rest of the contract: a failed fetch reaching the empty
              branch sends an operator to a konfig.hcl that is fine, which is
              what features/list-failure.test.tsx exists to catch. It also owns
              the aria-busy on the element whose content is being swapped, which
              this page did not carry at all. */}
          <ListBody
            state={{ isPending, isError, refetch, isFetching }}
            rows={shown.length}
            filtered={query !== ''}
            colSpan={COLUMNS}
            subject="modules"
            empty={{
              icon: Package,
              title: 'no modules yet',
              hint: "declare modules in your config repo's konfig.hcl; the controlplane syncs them here.",
            }}
          >
            {shown.map((row) => (
              <ModuleRow
                key={row.module.id}
                module={row.module}
                count={row.names.length}
                joined={row.joined}
                required={row.required}
                used={row.used}
                profilesKnown={profilesKnown}
                profilesFailed={profilesFailed}
              />
            ))}
          </ListBody>
        </Table>
      </ListCard>
    </div>
  )
}

// One module's row. memo because the page re-renders on every keystroke of the
// search box (the input is not debounced, only the filter is), and each row
// carries a hint tooltip, a date tooltip and up to two more triggers: without it
// a keystroke re-rendered every row to show the same table. The props are
// primitives or identities the memo above keeps stable, so a row renders only
// when something it shows changed.
const ModuleRow = memo(function ModuleRow({
  module,
  count,
  joined,
  required,
  used,
  profilesKnown,
  profilesFailed,
}: {
  module: Module
  // How many parameters it declares, and their names joined for the cell.
  count: number
  joined: string
  required: number
  used: number
  profilesKnown: boolean
  profilesFailed: boolean
}) {
  return (
    <RowLink to="/modules/$moduleId" params={{ moduleId: module.id }}>
      <RowName
        to="/modules/$moduleId"
        params={{ moduleId: module.id }}
        // max-w-md, and the render is what put it there: a module name
        // is a fully qualified path with no bound on it, and
        // uncapped this column claimed its max-content - 768px for
        // `platform/observability/prometheus-node-exporter-textfile-
        // collectors-eu-central-1` - which pushed required, used by,
        // updated and the chevron out past the card's edge. Capped,
        // the name wraps (break-words below) instead of taking the
        // whole table, and every column is on screen. Not `truncate`:
        // the name is the row's identity and this cell is a link, so
        // it can carry no hint - a name cut short here would have no
        // second reading anywhere.
        //
        // whitespace-normal because ui/table.tsx's TableCell is
        // `whitespace-nowrap`: with the cap alone the name did not
        // wrap at all, it overflowed its own cell and printed on top
        // of the parameters beside it, which the render showed as two
        // strings of monospace overlapping in one row.
        className="max-w-md whitespace-normal"
      >
        {/* mono because a module id is one, but no size step of its
            own: the sibling lists let the name inherit the table's
            text-sm, and this was the only page a shade off.
            break-words because a module path breaks at its own
            separators and only breaks mid-segment when a segment
            genuinely does not fit; break-all would put min-content at
            one character and let the column collapse (§3.3). */}
        <span className="font-mono break-words">{module.name}</span>
      </RowName>
      {/* A module with no parameters is a fixed bundle, not a gap in
          the data, so it reads as a dash like the other columns
          rather than as empty monospace.

          `max-w-xs` rather than the RowFill this cell used to be, and
          the render is what settled it: RowFill is `w-full max-w-0`,
          so it absorbs the table's *spare* width - and on this table
          there is none. A module name is a fully qualified path with
          no bound on it, and the name column sat at max-content
          (570px for `platform/observability/prometheus-node-exporter-
          textfile-collectors-eu-central-1`), so the column that was
          meant to take the slack was squeezed to about eight
          characters: every row read `OBSERVAB…`, `TRAEFIK_…`,
          `ssh_perm…`. §4's rule is one RowFill per table on the most
          descriptive column, and on this page that is the name - but
          the name is a link (RowName), so it cannot carry a hint and
          must not truncate. Capping this column instead leaves the
          name whole and gives the contract ~35 characters, with the
          full list in the hint. */}
      <TableCell className={cn(subtextClass, 'max-w-xs')}>
        {count === 0 ? (
          // The sr-only word because a lone em dash is announced as nothing,
          // which on this column reads as a cell that failed to render.
          <span className="text-muted-foreground/40">
            —<span className="sr-only">no parameters</span>
          </span>
        ) : (
          // HintTooltip rather than the native `title` this cell used
          // to carry: the cell truncates, so the hint is the only way
          // to read the contract of a module declaring six
          // parameters, and `title` waits out a browser-owned delay,
          // cannot be reached from the keyboard and ignores the
          // console's tooltip preference. `passthrough` keeps the
          // row's own click - without it the widest cell in the row
          // would be the one place clicking does nothing.
          <HintTooltip
            hint={joined}
            contentClassName="max-w-lg font-mono"
            underline={false}
            passthrough
            className="block max-w-full truncate font-mono"
          >
            {joined}
          </HintTooltip>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">{required}</TableCell>
      {/* Profiles that include this module, as three readings rather
          than one. The fleet is on its way, the profiles could not be
          loaded, or nothing includes it - the first two both used to
          render a bare dash, so a controlplane that had stopped
          answering looked like one that had not answered yet. */}
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {profilesFailed ? (
          <HintTooltip
            hint="the profiles could not be loaded, so how many include this module is unknown"
            className="text-muted-foreground"
          >
            ?
          </HintTooltip>
        ) : !profilesKnown ? (
          // Still counting, said for a screen reader the way the profiles
          // list says it: a bare dash announces as nothing, which is the
          // same reading as "no profile includes this".
          <span className="text-muted-foreground/40">
            —<span className="sr-only">not counted yet</span>
          </span>
        ) : used === 0 ? (
          <HintTooltip
            hint="no profile includes this module, so nothing it declares reaches an agent"
            className="text-foreground/70"
          >
            0
          </HintTooltip>
        ) : (
          used
        )}
      </TableCell>
      <TableCell className="text-muted-foreground">
        <DateTooltip date={module.updated_at} />
      </TableCell>
      <RowChevron />
    </RowLink>
  )
})
