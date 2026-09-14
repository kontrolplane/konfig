import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Braces } from 'lucide-react'
import type { Agent, Value } from '@/lib/api/types'
import { valuesQuery } from '@/features/values/queries'
import { agentsQuery } from '@/features/agents/queries'
import { selectorSummary } from '@/lib/selector'
import { matchedAgents, overriddenKeys } from '@/features/values/values'
import { useDebouncedValueWithStatus } from '@/hooks/use-debounced-value'
import { PageHeader } from '@/components/PageHeader'
import { ConfigFlow } from '@/components/ConfigFlow'
import { DateTooltip } from '@/components/DateTooltip'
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
import { Table, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const COLUMNS = 8

// How many keys to name before falling back to a count: enough to recognise the
// set, few enough that the selector column keeps the room to stay readable.
const KEY_PREVIEW = 2

// Stable empty lists. `values ?? []` inside the component builds a fresh array
// on every render, which is a new identity in the memo's dependencies below -
// so the whole clash computation re-ran on every keystroke of the search box,
// which is the one thing the memo exists to stop.
const NO_VALUES: Value[] = []
const NO_AGENTS: Agent[] = []

// The fleet's facts turn "agents" and "overridden" from potential into actual:
// both columns then answer what happens today, not what could happen.
export function View() {
  const [search, setSearch] = useState('')
  // Debounced, and the reason is not a request: this page filters the list it
  // already holds, so there is no query keyed on the text and nothing to
  // placeholder (features/agents/queries.ts says the same thing about the fleet
  // list). What the pause buys is the table: every row's `overridden` column is
  // clashesFor underneath - this set's keys × every other set × every matched
  // agent, with a RegExp compiled per glob requirement - so a keystroke that
  // re-filters is also a keystroke that re-renders the whole table. The input
  // itself is not debounced, so typing stays immediate.
  const [query, filtering] = useDebouncedValueWithStatus(search.trim().toLowerCase(), 300)
  const { data: values, isPending, isError } = useQuery(valuesQuery())
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())

  const all = values ?? NO_VALUES
  const fleet = agents ?? NO_AGENTS

  // Every derived fact a row needs, computed once per list rather than once per
  // render: see the debounce note above for what this costs when it is not
  // memoised. `haystack` is in here for the same reason - selectorSummary
  // builds a string per set, and doing that inside the filter meant building
  // one per set per keystroke.
  const rows = useMemo(
    () =>
      all.map((value) => {
        const keys = Object.keys(value.data ?? {}).sort((a, b) => a.localeCompare(b))
        return {
          value,
          keys,
          overridden: overriddenKeys(value, all, fleet),
          matched: matchedAgents(value, fleet).length,
          // Names, selectors and key names - never a value's contents. A filter
          // that matched contents would report by inference which set holds a
          // string the operator typed, and for a sealed value that is the one
          // thing this page must not answer.
          haystack: [value.name, selectorSummary(value.selector), ...keys].join(' ').toLowerCase(),
        }
      }),
    [all, fleet],
  )

  const shown = rows.filter((row) => query === '' || row.haystack.includes(query))

  return (
    <div>
      <PageHeader
        title="values"
        count={all.length}
        description="shared key/value data targeted at agents by their facts, managed as code in your git source."
      />

      {/* Where a value sits in the model it shares with profiles and modules.
          The three are separate pages and one mechanism, so each of them draws
          the same chain from its own position. */}
      <ConfigFlow subject="values" className="mb-6" />

      {/* Rendered while the list is still loading as well as once it has
          arrived: gated on `all.length` alone, the bar appeared with the data
          and pushed the whole card down a row on first paint. Still hidden for
          a list that is genuinely empty or failed, where there is nothing to
          search. */}
      {(isPending || all.length > 0) && (
        <ListSearch value={search} onChange={setSearch} placeholder="search values by name or key">
          {/* The pause between the last keystroke and the table catching up,
              said out loud. Not "loading": nothing is being fetched, and the
              rows on screen are the previous filter's. */}
          {filtering && (
            <span role="status" className="text-ui text-muted-foreground">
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
              <TableHead>keys</TableHead>
              <TableHead>selector</TableHead>
              <TableHead className="text-right">agents</TableHead>
              <TableHead className="text-right">priority</TableHead>
              <TableHead className="text-right">overridden</TableHead>
              <TableHead>updated</TableHead>
              {/* The chevron column: an affordance, not data, so it is left out
                  of the row's spoken columns rather than announced as blank. */}
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          {/* ListBody rather than the four conditions this page used to spell
              out above its rows. The order of those conditions is the whole
              contract - a failed fetch reaching the empty branch renders "no
              values yet" on an unreachable controlplane, which sends an
              operator to a konfig.hcl that is fine - and it is now written once
              in List.tsx instead of once here. It also owns the aria-busy on
              the element whose content is being swapped, which this page did
              not carry at all. */}
          <ListBody
            state={{ isPending, isError }}
            rows={shown.length}
            filtered={query !== ''}
            colSpan={COLUMNS}
            subject="values"
            empty={{
              icon: Braces,
              title: 'no values yet',
              hint: "declare values in your config repo's konfig.hcl; the controlplane syncs them here.",
            }}
          >
            {shown.map(({ value, keys, overridden, matched }) => (
              <RowLink key={value.id} to="/values/$valueId" params={{ valueId: value.id }}>
                {/* A set's name is declared in konfig.hcl and routinely reads
                    as a whole sentence of hyphens
                    (`traefik-dynamic-configuration-eu-central-1-emergency-override`).
                    TableCell is `whitespace-nowrap`, so at content width that
                    one name asked for ~490px, and in the render it took the
                    width the selector column needed: `role e…`, `enviro…`,
                    `all ag…` - a truncate with nothing left to truncate to,
                    with `updated` and the chevron pushed off the page
                    altogether. Allowed to wrap it breaks on its hyphens, which
                    is two readable lines, and auto layout gives the spare width
                    back to the selector. break-words rather than break-all for
                    the usual reason: min-content stays the longest segment, so
                    the column still claims a sensible share.

                    min-w-48 rather than the min-w-56 this floor was set to,
                    and typical content is what moved it. 14rem is wider than
                    any name a fleet really has: rendered against `web-tier`,
                    `base`, `observability` and `db-tuning` the column sat at
                    254px holding 75px of text, while the keys cell beside it
                    wrapped `LOG_LEVEL, NGINX_PORT` onto two lines - a
                    defensive floor squeezing its neighbour. 12rem still holds
                    every one of those names on one line, which is the point of
                    having a floor at all (min-content for a hyphenated name is
                    only its longest segment, so without one `nightly-patch`
                    would break at its hyphen), and hands the difference to the
                    keys column. It was tried at min-w-40 as well: that freed
                    another 32px and laddered the long name into five lines,
                    one word per line, which is §8 defect 3. */}
                <RowName
                  to="/values/$valueId"
                  params={{ valueId: value.id }}
                  className="min-w-48 whitespace-normal break-words"
                >
                  {value.name}
                </RowName>
                {/* Sized to its content up to a cap, so the preview never
                    clips a key and the "+N" always accounts for exactly what
                    is hidden; the selector column absorbs the spare width.

                    min-w-64 on the cell is the half that actually decides
                    this column's width, and the cap is the half that only looks
                    like it does. The selector cell below is this table's RowFill
                    (`w-full max-w-0`), and auto table layout answers a width
                    that large by giving every other column its *min-content*:
                    rendered against typical rows only, this column came out at
                    the min-content of one key name (~176px) and
                    `LOG_LEVEL, NGINX_PORT`, `LOKI_URL, SCRAPE_INTERVAL` and
                    `SHARED_BUFFERS, WORK_MEM` were all two lines while the
                    selector beside them sat on 350px of empty space. A cap
                    cannot fix that - it only clamps a column that is asking for
                    too much - so the floor is what holds a two-key preview on
                    one line. 16rem is what the longest of them measures, `+3`
                    included.

                    The cap is max-w-64 rather than the max-w-48 it was first
                    set to. 12rem is 20 characters of this mono face, and a
                    two-key preview is routinely longer than that: rendered
                    against the keys a fleet really declares,
                    `LOG_LEVEL, NGINX_PORT`, `LOKI_URL, SCRAPE_INTERVAL` and
                    `SHARED_BUFFERS, WORK_MEM` each came out as two lines - the
                    cap binding on the typical case, which is the one case it
                    must not bind on. 16rem holds all three on one line, the
                    first of them with its `+3` beside it, and still clamps the
                    cell's max- and min-content, so the 60-character key this
                    cap exists for cannot go back to deciding the table's width
                    (the note inside says what that looked like). The 4rem comes
                    from the name column's floor above and 2rem from the
                    selector, which is a RowFill with a hint on it: `role equals
                    database` now truncates a word earlier there, which is a
                    column doing what it was built to do rather than a cell
                    wrapping when it should not. */}
                <TableCell className="min-w-64">
                  {keys.length === 0 ? (
                    <span className="text-muted-foreground/40">—</span>
                  ) : (
                    <span className="flex max-w-64 items-baseline gap-1.5">
                      {/* min-w-0 + break-words under a max-w cap, and all three
                          are load-bearing. A value key is an operator-authored
                          identifier joined by underscores, which is a token no
                          browser will break: `TRAEFIK_DYNAMIC_CONFIGURATION_
                          MIDDLEWARE_RATELIMIT_FILE_PATH` is 60 characters of
                          min-content. Uncapped, this cell asked auto table
                          layout for ~450px, the table grew past the card, and
                          in the render the selector, agents, priority,
                          overridden and updated columns were all off the right
                          edge of the page - six of eight columns unreachable on
                          a desktop width, from one long key name.

                          The cap is what stops it: max-width clamps the cell's
                          min- and max-content contributions, so the column can
                          never claim more than 12rem however long the keys are,
                          and break-words then splits the one token that does
                          not fit rather than overflowing. Not break-all, which
                          would collapse min-content to a single character and
                          hand the whole column to the RowFill beside it (see
                          the audit page, where that rendered one identifier as
                          seven stacked fragments), and not truncate, because
                          "+N" only accounts for the keys it does not name.

                          whitespace-normal because ui/table's TableCell is
                          `whitespace-nowrap`, which every wrapping class on a
                          descendant is powerless against - with the cap alone
                          the keys simply overflowed the cell on one line and
                          painted straight over the selector column, which is
                          what the render showed. */}
                      <code className="min-w-0 whitespace-normal break-words text-ui text-muted-foreground">
                        {keys.slice(0, KEY_PREVIEW).join(', ')}
                      </code>
                      {/* A real button, not a focusable span: inside a RowLink
                          the row's click guard skips a,button,input, so the old
                          span made "+2" navigate to the value instead of just
                          showing the rest of the keys. */}
                      {keys.length > KEY_PREVIEW && (
                        <HintTooltip
                          hint={
                            <span className="break-words font-mono text-ui">
                              {keys.slice(KEY_PREVIEW).join(', ')}
                            </span>
                          }
                          className="shrink-0 whitespace-nowrap text-ui tabular-nums text-muted-foreground/60"
                        >
                          +{keys.length - KEY_PREVIEW}
                        </HintTooltip>
                      )}
                    </span>
                  )}
                </TableCell>
                <RowFill className="text-ui text-muted-foreground">
                  {/* HintTooltip rather than the native `title` this cell used
                      to carry: RowFill truncates, so the hint is the only way
                      to read a selector naming three facts, and `title` waits
                      out a browser-owned delay, cannot be reached from the
                      keyboard and ignores the console's tooltip preference. It
                      is also the cell that carries the row's width, so
                      `passthrough` keeps the row's own click - without it the
                      widest column would be the one place clicking does
                      nothing. */}
                  <HintTooltip
                    hint={selectorSummary(value.selector)}
                    contentClassName="max-w-lg font-mono"
                    underline={false}
                    passthrough
                    className="block max-w-full truncate font-mono"
                  >
                    {selectorSummary(value.selector)}
                  </HintTooltip>
                </RowFill>
                {/* Agents the selector matches right now: a set matching none is
                    config that reaches no machine. */}
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {fleetFailed ? (
                    // Three facts, three readings: the fleet is on its way, the
                    // fleet could not be loaded, or the selector matches
                    // nothing. The first two both used to render a bare dash,
                    // so a controlplane that had stopped answering looked like
                    // one that had not answered yet.
                    <HintTooltip
                      hint="the fleet could not be loaded, so how many agents this set reaches is unknown"
                      className="text-muted-foreground/60"
                    >
                      ?
                    </HintTooltip>
                  ) : !fleetKnown ? (
                    <span className="text-muted-foreground/40">—</span>
                  ) : matched === 0 ? (
                    <HintTooltip
                      hint="no agent matches this selector, so these keys reach no machine"
                      className="text-foreground/70"
                    >
                      0
                    </HintTooltip>
                  ) : (
                    matched
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {value.priority}
                </TableCell>
                {/* Keys another set overrides on an agent both actually match:
                    the part of this set that never takes effect. */}
                <TableCell className="text-right tabular-nums text-muted-foreground">
                  {overridden.length === 0 ? (
                    <span className="text-muted-foreground/40">—</span>
                  ) : (
                    <HintTooltip
                      hint={
                        <span className="break-words">
                          <span className="font-mono text-ui">{overridden.join(', ')}</span>{' '}
                          {overridden.length === 1 ? 'is' : 'are'} overridden on an agent this set
                          matches
                        </span>
                      }
                    >
                      {overridden.length}
                    </HintTooltip>
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground">
                  <DateTooltip date={value.updated_at} />
                </TableCell>
                <RowChevron />
              </RowLink>
            ))}
          </ListBody>
        </Table>
      </ListCard>
    </div>
  )
}
