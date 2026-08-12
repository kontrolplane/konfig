import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Layers } from 'lucide-react'
import { profilesQuery } from '@/lib/queries/profiles'
import { modulesQuery } from '@/lib/queries/modules'
import { agentsQuery } from '@/lib/queries/agents'
import { agentsMatching, selectorSummary } from '@/lib/selector'
import { includeIssues } from '@/lib/profiles'
import { PageHeader } from '@/components/PageHeader'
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
  const { data: profiles, isLoading } = useQuery(profilesQuery())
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
        description="config documents targeted at agents by their facts, layered lowest priority first so a later profile wins a resource. managed as code in your git source."
      />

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
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {!isLoading && all.length === 0 && (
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
                              <span
                                tabIndex={0}
                                className="shrink-0 text-amber-600 dark:text-amber-500"
                              >
                                <AlertTriangle className="size-3" />
                              </span>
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
