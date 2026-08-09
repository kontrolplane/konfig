import { useQuery } from '@tanstack/react-query'
import { Zap } from 'lucide-react'
import { type Reactor } from '@/lib/api/types'
import { reactorsQuery } from '@/lib/queries/reactors'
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

// pattern renders a reactor's match as category.event, with * for a wildcard.
function pattern(reactor: Reactor): string {
  return `${reactor.category || '*'}.${reactor.event || '*'}`
}

function target(reactor: Reactor): string {
  if (reactor.action === 'run') return reactor.function ?? ''
  if (reactor.action === 'webhook') return reactor.webhook_url ?? ''
  return ''
}

export function View() {
  const { data: reactors, isLoading } = useQuery(reactorsQuery())

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">reactors</h1>
        <p className="text-sm text-muted-foreground">managed in your git source</p>
      </div>

      <div className="overflow-hidden rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent border-b border-border">
              <TableHead>name</TableHead>
              <TableHead>on</TableHead>
              <TableHead>action</TableHead>
              <TableHead>target</TableHead>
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

            {!isLoading && (!reactors || reactors.length === 0) && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4} className="px-4 py-12">
                  <div className="flex flex-col items-center gap-3 text-center">
                    <div className="flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Zap className="size-5" />
                    </div>
                    <div className="space-y-1">
                      <p className="font-medium">no reactors yet</p>
                      <p className="text-sm text-muted-foreground">
                        declare reactors in your config repo's konfig.hcl; the controlplane
                        syncs them here.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              reactors?.map((reactor) => (
                <TableRow key={reactor.id}>
                  <TableCell className="px-4 py-3 font-medium">{reactor.name}</TableCell>
                  <TableCell className="px-4 py-3">
                    <code className="text-xs text-muted-foreground">{pattern(reactor)}</code>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <Badge variant="secondary">{reactor.action}</Badge>
                  </TableCell>
                  <TableCell className="px-4 py-3 text-muted-foreground">
                    <span className="font-mono text-xs">{target(reactor)}</span>
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
