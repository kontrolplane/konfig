import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Layers } from 'lucide-react'
import { profilesQuery } from '@/features/profiles/queries'
import { modulesQuery } from '@/features/modules/queries'
import { agentsQuery } from '@/features/agents/queries'
import { agentsMatching, selectorSummary } from '@/lib/selector'
import { includeIssues } from '@/features/profiles/profiles'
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
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const COLUMNS = 7

// How many module names to show before falling back to a count, so the column
// keeps to one line and leaves the selector room to stay readable.
const MODULE_PREVIEW = 2

// Agent facts turn "agents" from a guess into what applies today; the matcher
// mirrors pkg/targeting (see lib/selector.ts).
// The include problems it reports are a module that does not exist, an arg the
// module has no parameter for, and a required parameter left unset.
export function View() {
  const [search, setSearch] = useState('')
  const { data: profiles, isLoading, isError } = useQuery(profilesQuery())
  const { data: modules, isError: modulesFailed } = useQuery(modulesQuery())
  const { data: agents, isSuccess: fleetKnown, isError: fleetFailed } = useQuery(agentsQuery())
  const fleet = agents ?? []

  const query = search.trim().toLowerCase()
  const all = profiles ?? []
  const shown = all.filter(
    (p) =>
      query === '' ||
      p.name.toLowerCase().includes(query) ||
      selectorSummary(p.selector).toLowerCase().includes(query) ||
      (p.includes ?? []).some((inc) => inc.module.toLowerCase().includes(query)),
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

      {all.length > 0 && (
        <ListSearch
          value={search}
          onChange={setSearch}
          placeholder="search profiles by name or module"
        >
          {/* `modules == null` collapses "the modules fetch failed" into "no
              problems found", so the whole warning column disappears and the
              page asserts a clean bill of health it has not checked. The detail
              page has always said this ("modules unavailable, so args are
              unchecked"); the list said nothing at all. */}
          {modulesFailed && (
            <p className="shrink-0 text-ui text-muted-foreground">
              modules unavailable, so include args are unchecked
            </p>
          )}
        </ListSearch>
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
              <TableHead aria-hidden className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {/* A failed fetch leaves the list empty too, so say so rather than
                letting the empty state claim the config repo declares nothing.
                Through the shared row so this page and its siblings word the same
                failure the same way. */}
            {isError && <ListError colSpan={COLUMNS} subject="profiles" />}

            {!isLoading && !isError && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Layers}
                title="no profiles yet"
                hint="declare profiles in your config repo's konfig.hcl; the controlplane syncs them here."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="profiles" />
            )}

            {shown.map((p) => {
              const includes = p.includes ?? []
              const names = includes.map((inc) => inc.module)
              const matched = agentsMatching(p.selector, fleet)
              const issues =
                modules == null
                  ? 0
                  : includes.reduce(
                      (total, include) =>
                        total +
                        includeIssues(
                          include,
                          modules.find((m) => m.name === include.module),
                        ).length,
                      0,
                    )
              return (
                <RowLink key={p.id} to="/profiles/$profileId" params={{ profileId: p.id }}>
                  <RowName to="/profiles/$profileId" params={{ profileId: p.id }}>
                    {p.name}
                  </RowName>
                  {/* Sized to its content so a name is never clipped mid-word and
                      the "+N" accounts for exactly what is hidden. */}
                  <TableCell>
                    {names.length === 0 ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : (
                      <span className="flex items-baseline gap-1.5">
                        <code className="text-ui text-muted-foreground">
                          {names.slice(0, MODULE_PREVIEW).join(', ')}
                        </code>
                        {names.length > MODULE_PREVIEW && (
                          <HintTooltip
                            hint={
                              <span className="font-mono text-ui">
                                {names.slice(MODULE_PREVIEW).join(', ')}
                              </span>
                            }
                            className="shrink-0 whitespace-nowrap text-ui tabular-nums text-muted-foreground/60"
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
                                {issues} include {issues === 1 ? 'issue' : 'issues'}: an unknown
                                module, an unknown arg, or a required parameter left unset
                              </>
                            }
                          >
                            <Badge variant="warning" className="h-4 gap-1 px-1.5 tabular-nums">
                              <AlertTriangle aria-hidden />
                              {issues}
                            </Badge>
                          </HintTooltip>
                        )}
                      </span>
                    )}
                  </TableCell>
                  {/* The selector is truncated by RowFill, and a native `title`
                      is pointer-only: the column that answers "which agents is
                      this for" could not be read without a mouse. `passthrough`
                      keeps the row's own click. */}
                  <RowFill>
                    <HintTooltip
                      passthrough
                      underline={false}
                      hint={
                        <span className="break-words font-mono text-ui">
                          {selectorSummary(p.selector)}
                        </span>
                      }
                      className="block min-w-0 max-w-full truncate"
                    >
                      <code className="text-ui text-muted-foreground">
                        {selectorSummary(p.selector)}
                      </code>
                    </HintTooltip>
                  </RowFill>
                  {/* Agents the selector matches right now: a profile matching
                      none converges nowhere. */}
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {fleetFailed ? (
                      // A dash on its own reads as a content answer; this one
                      // means the question was never answered.
                      <HintTooltip
                        hint="could not load the fleet, so the match count is unknown"
                        className="text-muted-foreground/40"
                      >
                        —
                      </HintTooltip>
                    ) : !fleetKnown ? (
                      <Skeleton className="ml-auto h-4 w-6" />
                    ) : matched.length === 0 ? (
                      <HintTooltip
                        hint="no agent matches this selector, so this profile converges nowhere"
                        className="text-foreground/70"
                      >
                        0
                      </HintTooltip>
                    ) : (
                      matched.length
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {p.priority}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <DateTooltip date={p.updated_at} />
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
