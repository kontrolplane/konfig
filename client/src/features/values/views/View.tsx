import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Braces } from 'lucide-react'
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

const COLUMNS = 8

// How many keys to name before falling back to a count: enough to recognise the
// set, few enough that the selector column keeps the room to stay readable.
const KEY_PREVIEW = 2

export function View() {
  const [search, setSearch] = useState('')
  const { data: values, isLoading, isError } = useQuery(valuesQuery())
  // The fleet's facts turn "agents" and "overridden" from potential into actual:
  // both columns then answer what happens today, not what could happen.
  const { data: agents, isSuccess: fleetKnown } = useQuery(agentsQuery())
  const fleet = agents ?? []

  const query = search.trim().toLowerCase()
  const all = values ?? []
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
                the git repo instead of to the controlplane. */}
            {isError && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={AlertTriangle}
                title="could not load values"
                hint="the request to the controlplane failed; reload to try again."
              />
            )}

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
              const overridden = overriddenKeys(v, all, fleet)
              const matched = matchedAgents(v, fleet)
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
                        <code className="text-xs text-muted-foreground">
                          {keys.slice(0, KEY_PREVIEW).join(', ')}
                        </code>
                        {keys.length > KEY_PREVIEW && (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <span
                                tabIndex={0}
                                className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground/60 underline decoration-dotted"
                              >
                                +{keys.length - KEY_PREVIEW}
                              </span>
                            </TooltipTrigger>
                            <TooltipContent className="break-words">
                              <span className="font-mono text-xs">
                                {keys.slice(KEY_PREVIEW).join(', ')}
                              </span>
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </span>
                    )}
                  </TableCell>
                  <RowFill>
                    <code
                      className="text-xs text-muted-foreground"
                      title={selectorSummary(v.selector)}
                    >
                      {selectorSummary(v.selector)}
                    </code>
                  </RowFill>
                  {/* Agents the selector matches right now: a set matching none is
                      config that reaches no machine. */}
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
                          no agent matches this selector, so these keys reach no machine
                        </TooltipContent>
                      </Tooltip>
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
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span tabIndex={0} className="underline decoration-dotted">
                            {overridden.length}
                          </span>
                        </TooltipTrigger>
                        <TooltipContent className="break-words">
                          <span className="font-mono text-xs">{overridden.join(', ')}</span>{' '}
                          {overridden.length === 1 ? 'is' : 'are'} overridden on an agent this set
                          matches
                        </TooltipContent>
                      </Tooltip>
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
