import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Braces } from 'lucide-react'
import { valuesQuery } from '@/features/values/queries'
import { agentsQuery } from '@/features/agents/queries'
import { selectorSummary } from '@/lib/selector'
import { matchedAgents, overriddenKeys } from '@/features/values/values'
import { PageHeader } from '@/components/PageHeader'
import { ConfigFlow } from '@/components/ConfigFlow'
import { DateTooltip } from '@/components/DateTooltip'
import {
  ListCard,
  ListEmpty,
  ListError,
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { HintTooltip } from '@/components/HintTooltip'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const COLUMNS = 8

// How many keys to name before falling back to a count: enough to recognise the
// set, few enough that the selector column keeps the room to stay readable.
const KEY_PREVIEW = 2

// The fleet's facts turn "agents" and "overridden" from potential into actual:
// both columns then answer what happens today, not what could happen.
// A single frozen empty array for the `?? []` fallbacks that feed a useMemo.
//
// A fresh `[]` is a new identity every render, so while a query is still
// pending - or has failed - the memo below recomputed on every pass, which is
// exactly the work it was added to avoid. Once the data lands the reference is
// the query's own and stays stable, so this only matters at the edges; it is
// one constant rather than a useMemo per fallback.
const NONE: never[] = []

export function View() {
  const [search, setSearch] = useState('')
  const { data: values, isLoading, isError } = useQuery(valuesQuery())
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())
  const fleet = agents ?? NONE

  const query = search.trim().toLowerCase()
  const all = values ?? NONE

  // The clash graph, once per data change rather than once per row.
  //
  // overriddenKeys -> clashesFor walks every other set x every key x every
  // matched agent, and both of these used to run inside the row map - so the
  // whole thing was O(sets^2 x keys x agents) per render, re-run every ten
  // seconds by the fleet query's poll whether or not anything had changed.
  // Keyed by id, computed over `all` rather than `shown`, so typing in the
  // search box filters rows instead of rebuilding the graph.
  const relations = useMemo(
    () =>
      new Map(
        all.map((v) => [
          v.id,
          { matched: matchedAgents(v, fleet), overridden: overriddenKeys(v, all, fleet) },
        ]),
      ),
    [all, fleet],
  )
  const shown = all.filter(
    (v) =>
      query === '' ||
      v.name.toLowerCase().includes(query) ||
      selectorSummary(v.selector).toLowerCase().includes(query) ||
      Object.keys(v.data ?? {}).some((k) => k.toLowerCase().includes(query)),
  )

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

      {all.length > 0 && (
        <ListSearch
          value={search}
          onChange={setSearch}
          placeholder="search values by name or key"
        />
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
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {/* A failed fetch is not an empty fleet: saying "no values yet" here
                would read as "your config declares none", sending the operator to
                the git repo instead of to the controlplane.
                ListError rather than ListEmpty with the icon swapped: the icon
                circle, the centred measure and the deep padding are the shape the
                rest of the console uses for "nothing here yet", so an outage was
                dressed as a first run. */}
            {isError && <ListError colSpan={COLUMNS} subject="values" />}

            {!isLoading && !isError && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Braces}
                title="no values yet"
                hint="declare values in your config repo's konfig.hcl; the controlplane syncs them here."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="values" />
            )}

            {shown.map((v) => {
              const keys = Object.keys(v.data ?? {}).sort((a, b) => a.localeCompare(b))
              const { overridden, matched } = relations.get(v.id) ?? { overridden: [], matched: [] }
              return (
                <RowLink key={v.id} to="/values/$valueId" params={{ valueId: v.id }}>
                  <RowName to="/values/$valueId" params={{ valueId: v.id }}>
                    {v.name}
                  </RowName>
                  {/* Sized to its content, so the preview never clips a key
                      mid-word and the "+N" always accounts for exactly what is
                      hidden; the selector column absorbs the spare width. */}
                  <TableCell>
                    {keys.length === 0 ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : (
                      <span className="flex items-baseline gap-1.5">
                        <code className="text-ui text-muted-foreground">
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
                  {/* The selector is truncated by RowFill, and a native `title`
                      is pointer-only: the one column that has to be read to
                      answer "which agents is this for" could not be read at all
                      without a mouse. `passthrough` keeps the row's own click,
                      which a plain hint trigger would otherwise swallow. */}
                  <RowFill>
                    <HintTooltip
                      passthrough
                      underline={false}
                      hint={
                        <span className="break-words font-mono text-ui">
                          {selectorSummary(v.selector)}
                        </span>
                      }
                      className="block min-w-0 max-w-full truncate"
                    >
                      <code className="text-ui text-muted-foreground">
                        {selectorSummary(v.selector)}
                      </code>
                    </HintTooltip>
                  </RowFill>
                  {/* Agents the selector matches right now: a set matching none is
                      config that reaches no machine. */}
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {fleetFailed ? (
                      // A dash on its own reads as "no agents"; this one means
                      // the question was never answered.
                      <HintTooltip
                        hint="could not load the fleet, so the matching agents are unknown"
                        className="text-muted-foreground/40"
                      >
                        —
                      </HintTooltip>
                    ) : !fleetKnown ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : matched.length === 0 ? (
                      <HintTooltip
                        hint="no agent matches this selector, so these keys reach no machine"
                        className="text-foreground/70"
                      >
                        0
                      </HintTooltip>
                    ) : (
                      matched.length
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {v.priority}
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
                    <DateTooltip date={v.updated_at} />
                  </TableCell>
                  <RowChevron />
                </RowLink>
              )
            })}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  )
}
