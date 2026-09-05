import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Package } from 'lucide-react'
import { modulesQuery } from '@/features/modules/queries'
import { profilesQuery } from '@/features/profiles/queries'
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

const COLUMNS = 6

export function View() {
  const [search, setSearch] = useState('')
  const { data: modules, isLoading, isError } = useQuery(modulesQuery())
  const { data: profiles } = useQuery(profilesQuery())

  // How many profiles include each module, by name: the fastest way to spot a
  // module nothing uses.
  const usage = new Map<string, number>()
  for (const profile of profiles ?? []) {
    for (const include of profile.includes ?? []) {
      usage.set(include.module, (usage.get(include.module) ?? 0) + 1)
    }
  }

  const query = search.trim().toLowerCase()
  const all = modules ?? []
  const shown = all.filter(
    (m) =>
      query === '' ||
      m.name.toLowerCase().includes(query) ||
      (m.parameters ?? []).some((p) => p.name.toLowerCase().includes(query)),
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

      {all.length > 0 && (
        <ListSearch
          value={search}
          onChange={setSearch}
          placeholder="search modules by name or parameter"
        />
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
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {/* A failed fetch is not an empty repo: saying "no modules yet" here
                would tell an operator their config vanished. */}
            {isError && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={COLUMNS}
                  className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
                >
                  modules could not be loaded.
                </TableCell>
              </TableRow>
            )}

            {!isLoading && !isError && all.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Package}
                title="no modules yet"
                hint="declare modules in your config repo's konfig.hcl; the controlplane syncs them here."
              />
            )}

            {!isLoading && all.length > 0 && shown.length === 0 && (
              <ListNoMatches colSpan={COLUMNS} label="modules" />
            )}

            {shown.map((m) => {
              const params = m.parameters ?? []
              const names = params.map((p) => p.name).join(', ')
              const required = params.filter((p) => p.default == null).length
              const used = usage.get(m.name) ?? 0
              return (
                <RowLink key={m.id} to="/modules/$moduleId" params={{ moduleId: m.id }}>
                  <RowName to="/modules/$moduleId" params={{ moduleId: m.id }}>
                    <span className="font-mono text-[13px]">{m.name}</span>
                  </RowName>
                  {/* A module with no parameters is a fixed bundle, not a gap in
                      the data, so it reads as a dash like the other columns
                      rather than as empty monospace. */}
                  <RowFill>
                    {params.length === 0 ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : (
                      <code className="text-xs text-muted-foreground" title={names}>
                        {names}
                      </code>
                    )}
                  </RowFill>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {required}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {!profiles ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : used === 0 ? (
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
                          no profile includes this module, so nothing it declares reaches an agent
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      used
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    <DateTooltip date={m.updated_at} />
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
