import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Database, Plus } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { isManager, type Value, type Requirement } from '@/lib/api/types'
import { valuesQuery } from '@/lib/queries/values'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

function requirementSummary(r: Requirement): string {
  if (r.operator === 'exists') return `${r.fact} exists`
  if (r.operator === 'in') return `${r.fact} in ${(r.values ?? []).join('|')}`
  return `${r.fact} ${r.operator} ${r.value ?? ''}`.trim()
}

// A short human summary of a value's selector for the list row.
function selectorSummary(value: Value): string {
  const reqs = value.selector.requirements
  if (reqs.length === 0) return 'all agents'
  return reqs.map(requirementSummary).join(', ')
}

export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const { data: values, isLoading } = useQuery(valuesQuery())

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">values</h1>
        {manager && (
          <Button size="sm" asChild>
            <Link to="/values/new">
              <Plus />
              create value
            </Link>
          </Button>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>name</TableHead>
              <TableHead>selector</TableHead>
              <TableHead>priority</TableHead>
              <TableHead>keys</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell colSpan={4} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {!isLoading && (!values || values.length === 0) && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Database className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no values yet</p>
                      <p className="text-sm text-muted-foreground">
                        create one to expose key/value data to config templates by agent facts.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              values?.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="px-4 py-3">
                    <Link
                      to="/values/$valueId"
                      params={{ valueId: p.id }}
                      className="font-medium hover:underline"
                    >
                      {p.name}
                    </Link>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    <code className="text-xs">{selectorSummary(p)}</code>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">{p.priority}</TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {Object.keys(p.data ?? {}).length}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
