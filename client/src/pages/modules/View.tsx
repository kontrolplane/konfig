import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Blocks, Plus } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { isManager } from '@/lib/api/types'
import { modulesQuery } from '@/lib/queries/modules'
import { Badge } from '@/components/ui/badge'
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

export function View() {
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const { data: modules, isLoading } = useQuery(modulesQuery())

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">modules</h1>
        {manager && (
          <Button size="sm" asChild>
            <Link to="/modules/new">
              <Plus />
              create module
            </Link>
          </Button>
        )}
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>name</TableHead>
              <TableHead>format</TableHead>
              <TableHead>parameters</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading &&
              Array.from({ length: 3 }).map((_, i) => (
                <TableRow key={i} className="hover:bg-transparent">
                  <TableCell colSpan={3} className="px-4">
                    <Skeleton className="h-5 w-full" />
                  </TableCell>
                </TableRow>
              ))}

            {!isLoading && (!modules || modules.length === 0) && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={3} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Blocks className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no modules yet</p>
                      <p className="text-sm text-muted-foreground">
                        create a reusable, parameterized config bundle to include in profiles.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              modules?.map((f) => (
                <TableRow key={f.id}>
                  <TableCell className="px-4 py-3">
                    <Link
                      to="/modules/$moduleId"
                      params={{ moduleId: f.id }}
                      className="font-medium hover:underline"
                    >
                      {f.name}
                    </Link>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <Badge variant="secondary">{f.format}</Badge>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    {(f.parameters ?? []).length}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
