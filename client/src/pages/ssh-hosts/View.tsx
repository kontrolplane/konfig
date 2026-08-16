import { useQuery } from '@tanstack/react-query'
import { queryOptions } from '@tanstack/react-query'
import { Terminal } from 'lucide-react'
import { api } from '@/lib/api'
import { PageHeader } from '@/components/PageHeader'
import { ListCard, ListEmpty, ListLoading, RowFill } from '@/components/List'
import { Badge } from '@/components/ui/badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const COLUMNS = 4

const sshHostsQuery = queryOptions({
  queryKey: ['ssh-hosts'],
  queryFn: () => api.sshHosts.list(),
})

// The agentless half of the fleet.
//
// `GET /ssh-hosts` existed with no page at all, so a fleet that is part agent
// and part SSH rendered as half a fleet: the hosts were targeted by the same
// selectors, converged by the same profiles and counted in the same jobs, and
// simply could not be seen. Read-only, like everything else the config repo
// declares.
export function View() {
  const { data, isLoading, isError } = useQuery(sshHostsQuery)
  const hosts = data ?? []

  return (
    <div>
      <PageHeader
        title="ssh hosts"
        count={hosts.length}
        description={
          <>
            machines managed over ssh rather than by an installed agent, declared as{' '}
            <code className="text-xs">ssh_host</code> blocks in your git source. the same selectors,
            profiles and values target them.
          </>
        }
      />

      <ListCard>
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border hover:bg-transparent">
              <TableHead>name</TableHead>
              <TableHead>address</TableHead>
              <TableHead>user</TableHead>
              <TableHead>facts</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && <ListLoading colSpan={COLUMNS} />}

            {isError && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={COLUMNS}
                  className="whitespace-normal py-10 text-center text-sm text-muted-foreground"
                >
                  ssh hosts could not be loaded; the request to the controlplane failed.
                </TableCell>
              </TableRow>
            )}

            {!isLoading && !isError && hosts.length === 0 && (
              <ListEmpty
                colSpan={COLUMNS}
                icon={Terminal}
                title="no ssh hosts"
                hint="declare an ssh_host block in your config repo to manage a machine without an agent."
              />
            )}

            {hosts.map((host) => (
              <TableRow key={host.id}>
                <TableCell className="font-medium">{host.name}</TableCell>
                <RowFill>
                  <code className="text-xs text-muted-foreground">
                    {host.address}
                    {host.port && host.port !== 22 ? `:${host.port}` : ''}
                  </code>
                </RowFill>
                <TableCell className="text-muted-foreground">{host.user || 'root'}</TableCell>
                <TableCell>
                  {/* Facts are operator-declared for an ssh host rather than
                      reported, which is what makes them targetable at all. */}
                  <div className="flex flex-wrap gap-1">
                    {Object.entries(host.facts ?? {}).map(([key, value]) => (
                      <Badge key={key} variant="secondary" className="font-mono font-normal">
                        {key}={value}
                      </Badge>
                    ))}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ListCard>
    </div>
  )
}
