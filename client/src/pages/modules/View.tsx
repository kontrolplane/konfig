import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Package } from 'lucide-react'
import { modulesQuery } from '@/lib/queries/modules'
import { profilesQuery } from '@/lib/queries/profiles'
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
  const { data: modules, isLoading } = useQuery(modulesQuery())
  const { data: profiles } = useQuery(profilesQuery())

  // How many profiles include each module, by name — the fastest way to spot a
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
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {!isLoading && all.length === 0 && (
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
              const required = params.filter((p) => p.default == null).length
              const used = usage.get(m.name) ?? 0
              return (
                <RowLink key={m.id} to="/modules/$moduleId" params={{ moduleId: m.id }}>
                  <RowName to="/modules/$moduleId" params={{ moduleId: m.id }}>
                    <span className="font-mono text-[13px]">{m.name}</span>
                  </RowName>
                  <RowFill>
                    <code className="text-xs text-muted-foreground">
                      {params.length === 0 ? '—' : params.map((p) => p.name).join(', ')}
                    </code>
                  </RowFill>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {required}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">
                    {profiles ? used : '—'}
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
