import { memo, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Layers } from 'lucide-react'
import type { Agent, Module, Profile } from '@/lib/api/types'
import { profilesQuery } from '@/features/profiles/queries'
import { modulesQuery } from '@/features/modules/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching, selectorSummary } from '@/lib/selector'
import { includeIssues } from '@/features/profiles/profiles'
import { useDebouncedValueWithStatus } from '@/hooks/use-debounced-value'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/PageHeader'
import { ConfigFlow } from '@/components/ConfigFlow'
import { DateTooltip } from '@/components/DateTooltip'
import { subtextClass } from '@/components/typography'
import {
  ListBody,
  ListCard,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import { Badge } from '@/components/ui/badge'
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 7

// How many module names to show before falling back to a count, so the column
// keeps to one line and leaves the selector room to stay readable.
const MODULE_PREVIEW = 2

// Stable empty lists. `profiles ?? []` inside the component builds a fresh array
// on every render, which is a new identity in the memo's dependencies below - so
// the whole per-row computation (a selector match against the fleet and an
// include check against every module, per profile) re-ran on every keystroke of
// the search box, which is the one thing the memo exists to stop.
const NO_PROFILES: Profile[] = []
const NO_AGENTS: Agent[] = []
const NO_MODULES: Module[] = []

// Agent facts turn "agents" from a guess into what applies today; the matcher
// mirrors pkg/targeting (see lib/selector.ts).
// The include problems it reports are a module that does not exist, an arg the
// module has no parameter for, and a required parameter left unset.
export function View() {
  const [search, setSearch] = useState('')
  // Debounced, and the reason is not a request: this page filters the list it
  // already holds, so there is no query keyed on the text and nothing to
  // placeholder (features/agents/queries.ts says the same thing about the fleet
  // list). What the pause buys is the table: every row re-runs its selector
  // against the whole fleet and its includes against every module, with a RegExp
  // compiled per glob requirement, so a keystroke that re-filters is also a
  // keystroke that re-renders the table. The input itself is not debounced, so
  // typing stays immediate.
  const [query, filtering] = useDebouncedValueWithStatus(search.trim().toLowerCase(), 300)

  // isPending, not isLoading. v5's isLoading is `isPending && isFetching`, and
  // the gap between them is not academic: a first load that is paused rather
  // than in flight - an offline browser, a retry sitting in backoff - leaves
  // isLoading false with no data at all, so the branch walked straight past the
  // skeleton into "no profiles yet" and told the operator their config repo
  // declares nothing. ListBody takes the two flags and owns the order.
  const { data: profiles, isPending, isError, refetch, isFetching } = useQuery(profilesQuery())
  const { data: modules, isError: modulesFailed } = useQuery(modulesQuery())
  // Three readings out of one query, because this page reads two lists and a
  // partial failure is the normal case: the profiles can be perfectly fine while
  // the fleet is unreachable. `fleetKnown` is isSuccess, so it is false while the
  // fleet is on its way *and* when it failed, and `fleetFailed` separates those
  // two - see the agents column below for why collapsing them is the worst bug
  // this page can have.
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())

  const all = profiles ?? NO_PROFILES
  const fleet = agents ?? NO_AGENTS
  const declaredModules = modules ?? NO_MODULES
  // Whether the organisation's modules have loaded at all. Until they have,
  // every include would be flagged as naming a module that does not exist, so
  // the column would show a wall of false typos. Detail.tsx draws the same
  // distinction for the same reason.
  const modulesKnown = modules != null

  // Every derived fact a row needs, computed once per list rather than once per
  // render: see the debounce note above for what this costs when it is not
  // memoised. `haystack` is in here for the same reason - selectorSummary builds
  // a string per profile, and doing that inside the filter meant building one per
  // profile per keystroke.
  //
  // The module lookup is a Map rather than the `modules.find(...)` this used to
  // run inside the reduce: that was a scan of every module per include per
  // profile per render, which on a config repo with a module per service is the
  // page's whole cost for no reason.
  //
  // The fleet's half lives in a memo of its own, below. The agents query polls
  // every ten seconds and nearly every poll is a new array (a heartbeat moved),
  // so with the match count in here each poll also rebuilt every profile's
  // selector summary, include check and haystack - and handed every row a new
  // object, so nothing beneath could bail out either. Split, a poll recounts
  // matches and the rest of the row stays the same object.
  const rows = useMemo(() => {
    const byName = new Map(declaredModules.map((module) => [module.name, module]))
    return all.map((profile) => {
      const includes = profile.includes ?? []
      const names = includes.map((include) => include.module)
      // selectorSummary answers "all agents" for a selector with no
      // requirements, and that is not a rendering shortcut - it is what
      // pkg/targeting does, and agentsMatching agrees with it, so the column
      // beside this one counts the whole fleet. The two readings come from the
      // same mirror and cannot contradict each other.
      const selector = selectorSummary(profile.selector)
      return {
        profile,
        names,
        selector,
        issues: modulesKnown
          ? includes.reduce(
              (total, include) => total + includeIssues(include, byName.get(include.module)).length,
              0,
            )
          : 0,
        haystack: [profile.name, selector, ...names].join(' ').toLowerCase(),
      }
    })
  }, [all, declaredModules, modulesKnown])

  // Agents each profile's selector matches right now, by profile id. A Map
  // rather than a field on the row, so the row object above survives a poll and
  // ProfileRow's memo can compare it by identity.
  const matched = useMemo(
    () =>
      new Map(all.map((profile) => [profile.id, agentsMatching(profile.selector, fleet).length])),
    [all, fleet],
  )

  // Memoised so a re-render that is not a new filter (a fleet poll, the
  // `filtering` flag flipping) does not rescan every haystack.
  const shown = useMemo(
    () => (query === '' ? rows : rows.filter((row) => row.haystack.includes(query))),
    [rows, query],
  )

  return (
    <div>
      <PageHeader
        title="profiles"
        count={all.length}
        description="config documents targeted at agents by their facts, managed as code in your git source."
      />

      {/* Where a profile sits in the model it shares with values and modules.
          The three are separate pages and one mechanism, so each of them draws
          the same chain from its own position. */}
      <ConfigFlow subject="profiles" className="mb-6" />

      {/* Rendered while the list is still loading as well as once it has
          arrived: gated on `all.length` alone, the bar appeared with the data
          and pushed the whole card down a row on first paint, which on a page
          that polls is a click landing on the wrong row. Still hidden for a list
          that is genuinely empty or failed, where there is nothing to search. */}
      {(isPending || all.length > 0) && (
        <ListSearch
          value={search}
          onChange={setSearch}
          placeholder="search profiles by name or module"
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

      {/* Why the warning badges are missing, rather than letting their absence
          read as "nothing is wrong with any of these includes". Same sentence as
          the detail page's includes card, so one outage is not described two
          ways. Not a live region: it is content the operator navigates to, not
          an answer to something they just did. */}
      {modulesFailed && (
        <p className={cn(subtextClass, 'mb-2')}>
          modules could not be loaded, so include args are unchecked.
        </p>
      )}

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>modules</TableHead>
              <TableHead>selector</TableHead>
              <TableHead className="text-right">agents</TableHead>
              <TableHead className="text-right">priority</TableHead>
              <TableHead>updated</TableHead>
              {/* The chevron column: an affordance, not data, so it is left out
                  of the row's spoken columns rather than announced as blank. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          {/* ListBody rather than the four conditions this page used to spell out
              above its rows. The order of those conditions is the whole contract
              - a failed fetch reaching the empty branch renders "no profiles yet"
              on an unreachable controlplane, which sends an operator to a
              konfig.hcl that is fine while the broken thing says nothing - and it
              is now written once in List.tsx instead of once here. It also owns
              the aria-busy on the element whose content is being swapped, and the
              single skeleton announcement, neither of which this page carried.
              The copy is unchanged: features/list-failure.test.tsx pins both
              sentences. */}
          <ListBody
            state={{ isPending, isError, refetch, isFetching }}
            rows={shown.length}
            filtered={query !== ''}
            colSpan={COLUMNS}
            subject="profiles"
            empty={{
              icon: Layers,
              title: 'no profiles yet',
              hint: "declare profiles in your config repo's konfig.hcl; the controlplane syncs them here.",
            }}
          >
            {shown.map((row) => (
              <ProfileRow
                key={row.profile.id}
                row={row}
                matched={matched.get(row.profile.id) ?? 0}
                fleetKnown={fleetKnown}
                fleetFailed={fleetFailed}
              />
            ))}
          </ListBody>
        </Table>
      </ListCard>
    </div>
  )
}

// The fields of a row that depend only on the profile and the modules, built
// once per list by the memo in View.
interface Row {
  profile: Profile
  names: string[]
  selector: string
  issues: number
  haystack: string
}

// One profile's row. memo, and fed the row object from View's memo plus three
// primitives, so a fleet poll re-renders only the rows whose match count moved
// and a new filter re-renders none of the rows that stay - instead of every row
// rebuilding its tooltips and router links to draw the same markup.
const ProfileRow = memo(function ProfileRow({
  row: { profile, names, selector, issues },
  matched,
  fleetKnown,
  fleetFailed,
}: {
  row: Row
  matched: number
  fleetKnown: boolean
  fleetFailed: boolean
}) {
  return (
    <RowLink key={profile.id} to="/profiles/$profileId" params={{ profileId: profile.id }}>
      {/* whitespace-normal, because TableCell's base is
          `whitespace-nowrap`: `decommissioned-legacy-mail-relay-profile`
          was pinned at max-content, which is 330px of a seven-column
          table spent on one name. It wraps at its hyphens now, and
          break-words is the floor under a name with no hyphen in it. */}
      {/* min-w-40 is the floor, and it is load-bearing rather than
          defensive. The selector cell below is this table's RowFill
          (`w-full max-w-0`), and auto table layout answers a width
          that large by giving every other column its *min-content* -
          not its max-content. Rendered against typical rows only, the
          name column came out at 140px and `nightly-patch` broke at
          its hyphen (min-content for a hyphenated name is `nightly-`,
          62px) while the selector column sat on 400px of empty space.
          10rem holds the names a config repo really declares on one
          line and still lets a 40-character name wrap. */}
      <RowName
        to="/profiles/$profileId"
        params={{ profileId: profile.id }}
        className="min-w-40 whitespace-normal break-words"
      >
        {profile.name}
      </RowName>
      {/* This cell used to be left at content width, on the reasoning
          that a name is then never clipped mid-word. In the render
          that was the bug: TableCell is `whitespace-nowrap`, so two
          40-character module names joined by ", " held the column at
          780px of max-content, the table's min-content went past the
          card, and Card's `overflow-hidden` swallowed the four columns
          to the right of it - selector, agents, priority and updated
          were simply not on the page at 1024px, and at 560px the
          module name itself was cut mid-word as well.
          So: wrap (module names break at their slashes), a min-w floor
          so the column still claims real width under auto table
          layout, and a max-w cap so it cannot go back to deciding the
          table's width on its own. */}
      {/* min-w-80 rather than the min-w-44 this floor was set to,
          and the same RowFill mechanism is why. 11rem was picked to
          be "real width" without measuring what the column holds: the
          mixed render hid it, because the long module name's own
          min-content (`platform/observability/prometheus-` - `/` is
          not a break opportunity in WebKit, `-` is) held the column
          at 320px on its own. With only typical rows in the table the
          floor is all there is, and at 176px
          `modules/nginx, node-exporter` came out as three lines, one
          of them holding nothing but the issue badge. 20rem is what
          two typical module names plus that badge measure (~296px),
          so the cap beside it is now the same width: the column is a
          predictable 20rem, and the spare width goes to the selector
          fill, which had 400px of it to give. */}
      <TableCell className="min-w-80 max-w-xs whitespace-normal">
        {names.length === 0 ? (
          <span className="text-muted-foreground/40">
            —<span className="sr-only">no modules</span>
          </span>
        ) : (
          // Inline flow rather than the flex row this was. Once the
          // cell wraps, a flex item is a box: the `code` became a
          // three-line block and the "+1" and the issues badge were
          // laid out beside that whole box, aligned to its first
          // baseline - so in the render they floated at the top right
          // of the cell, a line clear of the names they qualify.
          // Inline, they follow the last module name.
          <span className="space-x-1.5">
            <code className={cn(subtextClass, 'min-w-0 break-words')}>
              {names.slice(0, MODULE_PREVIEW).join(', ')}
            </code>
            {names.length > MODULE_PREVIEW && (
              <HintTooltip
                hint={
                  <span className="break-words font-mono text-ui">
                    {names.slice(MODULE_PREVIEW).join(', ')}
                  </span>
                }
                className="shrink-0 whitespace-nowrap text-ui tabular-nums text-muted-foreground"
              >
                +{names.length - MODULE_PREVIEW}
              </HintTooltip>
            )}
            {/* The badge sat in a focusable span with no role, and
                List.tsx's row-click guard skips a,button,input but not
                a span - so clicking the warning opened the profile
                instead of explaining itself. A real trigger fixes the
                announcement and the click at once. */}
            {issues > 0 && (
              <HintTooltip
                underline={false}
                hint={
                  <>
                    {issues} include {issues === 1 ? 'issue' : 'issues'}: an unknown module, an
                    unknown arg, or a required parameter left unset
                  </>
                }
              >
                {/* min-h-4 rather than h-4: a fixed height on a badge
                    is what clipped a wrapping one to half its line
                    top and bottom (see ui/badge.tsx). This one holds a
                    count and an icon and never wraps today, so the
                    rendered height is unchanged - it just grows
                    instead of cutting if it ever does. */}
                <Badge variant="warning" className="min-h-4 gap-1 px-1.5 tabular-nums">
                  <AlertTriangle aria-hidden />
                  {issues}
                </Badge>
              </HintTooltip>
            )}
          </span>
        )}
      </TableCell>
      <RowFill className={subtextClass}>
        {/* HintTooltip rather than the native `title` this cell used to
            carry: RowFill truncates, so the hint is the only way a
            sighted operator reads a selector naming three facts, and
            `title` waits out a browser-owned delay, cannot be reached
            from the keyboard and ignores the console's tooltip
            preference. It is also the cell that carries the row's
            width, so `passthrough` keeps the row's own click - without
            it the widest column would be the one place clicking does
            nothing.

            It costs a second tab stop per row, which DateTooltip
            deliberately refuses for its own trigger. The difference is
            what the stop is worth: a date's exact instant is already in
            the row as sr-only text, so focusing it leads nowhere, while
            a clipped selector has no other reading for anyone not using
            a pointer. */}
        <HintTooltip
          hint={selector}
          contentClassName="max-w-lg font-mono"
          underline={false}
          passthrough
          className="block max-w-full truncate font-mono"
        >
          {selector}
        </HintTooltip>
      </RowFill>
      {/* Agents the selector matches right now: a profile matching none
          converges nowhere.
          Four facts and four readings, and the reason they are not
          three: the fleet is on its way, the fleet could not be read,
          the selector matches nothing, or it matches n. A failed agents
          query that fell through to `matched.length` would render 0 on
          every row - a whole page of profiles reaching no machine,
          which reads as a fleet-wide misconfiguration rather than as
          one request that did not answer. */}
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {fleetFailed ? (
          <HintTooltip
            hint="the fleet could not be loaded, so how many agents this profile reaches is unknown"
            className="text-muted-foreground"
          >
            ?
          </HintTooltip>
        ) : !fleetKnown ? (
          // Still counting. A dash rather than a skeleton: the rest of
          // the row is real data, and a grey bar in one cell of a live
          // row reads as a column that broke. The sr-only word is
          // because a lone em dash is announced as nothing at all,
          // which is the same reading as a count of none.
          <span className="text-muted-foreground/40">
            —<span className="sr-only">not counted yet</span>
          </span>
        ) : matched === 0 ? (
          <HintTooltip
            hint="no agent matches this selector, so this profile converges nowhere"
            className="text-foreground/70"
          >
            0
          </HintTooltip>
        ) : (
          matched
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums text-muted-foreground">
        {profile.priority}
      </TableCell>
      <TableCell className="text-muted-foreground">
        <DateTooltip date={profile.updated_at} />
      </TableCell>
      <RowChevron />
    </RowLink>
  )
})
