import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Zap, Plus } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { isManager, type Reactor } from '@/lib/api/types'
import { reactorsQuery } from '@/lib/queries/reactors'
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
  const { account } = useAuth()
  const manager = isManager(account?.role)
  const { data: reactors, isLoading } = useQuery(reactorsQuery())

  return (
    <div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold">reactors</h1>
        {manager && (
          <Button size="sm" asChild>
            <Link to="/reactors/new">
              <Plus />
              create reactor
            </Link>
          </Button>
        )}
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
                        create a rule that reacts to a fleet event: re-converge an agent, run a
                        function, or call a webhook.
                      </p>
                    </div>
                  </div>
                </TableCell>
              </TableRow>
            )}

            {!isLoading &&
              reactors?.map((reactor) => (
                <TableRow key={reactor.id}>
                  <TableCell className="px-4 py-3">
                    <Link
                      to="/reactors/$reactorId"
                      params={{ reactorId: reactor.id }}
                      className="font-medium hover:underline"
                    >
                      {reactor.name}
                    </Link>
                  </TableCell>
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
