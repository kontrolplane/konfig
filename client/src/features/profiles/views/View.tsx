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
  ListLoading,
  ListNoMatches,
  ListSearch,
  RowChevron,
  RowFill,
  RowLink,
  RowName,
} from '@/components/List'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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

export function View() {
  const [search, setSearch] = useState('')
  const { data: profiles, isLoading, isError } = useQuery(profilesQuery())
  const { data: modules } = useQuery(modulesQuery())
  // Agent facts turn "agents" from a guess into what applies today; the matcher
  // mirrors pkg/targeting (see lib/selector.ts).
  const { data: agents, isSuccess: fleetKnown } = useQuery(agentsQuery())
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
        />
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
                letting the empty state claim the config repo declares nothing. */}
            {isError && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={COLUMNS}
                  className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
                >
                  profiles could not be loaded; the controlplane request failed.
                </TableCell>
              </TableRow>
            )}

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
              // An include naming a module that does not exist, passing an arg the
              // module has no parameter for, or leaving a required one unset.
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
                        <code className="text-xs text-muted-foreground">
                          {names.slice(0, MODULE_PREVIEW).join(', ')}
                        </code>
                        {names.length > MODULE_PREVIEW && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span
                                tabIndex={0}
                                className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground/60 underline decoration-dotted"
                              >
                                +{names.length - MODULE_PREVIEW}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent>
                              <span className="font-mono text-xs">
                                {names.slice(MODULE_PREVIEW).join(', ')}
                              </span>
                            </TooltipContent>
                          </Tooltip>
                        )}
                        {issues > 0 && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Badge
                                variant="warning"
                                tabIndex={0}
                                aria-label={`${issues} include ${issues === 1 ? 'issue' : 'issues'}`}
                                className="h-4 gap-1 px-1.5 tabular-nums"
                              >
                                <AlertTriangle aria-hidden />
                                {issues}
                              </Badge>
                            </TooltipTrigger>
                            <TooltipContent>
                              {issues} include {issues === 1 ? 'issue' : 'issues'}: an unknown
                              module, an unknown arg, or a required parameter left unset
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </span>
                    )}
                  </TableCell>
                  <RowFill>
                    <code
                      className="text-xs text-muted-foreground"
                      title={selectorSummary(p.selector)}
                    >
                      {selectorSummary(p.selector)}
                    </code>
                  </RowFill>
                  {/* Agents the selector matches right now: a profile matching
                      none converges nowhere. */}
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {!fleetKnown ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : matched.length === 0 ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span
                            tabIndex={0}
                            className="text-foreground/70 underline decoration-dotted"
                          >
                            0
                          </span>
                        </TooltipTrigger>
                        <TooltipContent>
                          no agent matches this selector, so this profile converges nowhere
                        </TooltipContent>
                      </Tooltip>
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
