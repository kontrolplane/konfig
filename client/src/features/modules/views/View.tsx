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

const COLUMNS = 6

// How many profiles include each module, by name: the fastest way to spot a
// module nothing uses.
export function View() {
  const [search, setSearch] = useState('')
  const { data: modules, isLoading, isError } = useQuery(modulesQuery())
  const { data: profiles, isError: profilesFailed } = useQuery(profilesQuery())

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
                would tell an operator their config vanished. Naming the
                controlplane is the point of separating the two, and the old copy
                stopped at "could not be loaded" - which says which page failed but
                not where to go. */}
            {isError && <ListError colSpan={COLUMNS} subject="modules" />}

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
                    {/* mono because a module id is one, but no size step of its
                        own: the sibling lists let the name inherit the table's
                        text-sm, and this was the only page a shade off. */}
                    <span className="font-mono">{m.name}</span>
                  </RowName>
                  {/* A module with no parameters is a fixed bundle, not a gap in
                      the data, so it reads as a dash like the other columns
                      rather than as empty monospace. */}
                  {/* The parameter list is truncated by RowFill, and a native
                      `title` is pointer-only: the column an operator reads to
                      see what a module takes could not be read at all without a
                      mouse. `passthrough` keeps the row's own click, which a
                      plain hint trigger would otherwise swallow. */}
                  <RowFill>
                    {params.length === 0 ? (
                      <span className="text-muted-foreground/40">—</span>
                    ) : (
                      <HintTooltip
                        passthrough
                        underline={false}
                        hint={<span className="break-words font-mono text-ui">{names}</span>}
                        className="block min-w-0 max-w-full truncate"
                      >
                        <code className="text-ui text-muted-foreground">{names}</code>
                      </HintTooltip>
                    )}
                  </RowFill>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {required}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {profilesFailed ? (
                      // A dash on its own reads as "nothing includes this"; this
                      // one means the question was never answered.
                      <HintTooltip
                        hint="could not load the profiles, so usage is unknown"
                        className="text-muted-foreground/40"
                      >
                        —
                      </HintTooltip>
                    ) : !profiles ? (
                      <span className="text-muted-foreground/40">—</span>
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
