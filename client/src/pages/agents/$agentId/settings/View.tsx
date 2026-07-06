import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { agentKeys } from '@/lib/queries/agents'
import { teamsQuery } from '@/lib/queries/teams'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { TeamMultiSelect } from '@/components/TeamMultiSelect'
import { useAgent, useAgentId, useAgentTeams } from '../agent'

export function View() {
  const agentId = useAgentId()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { data: agent } = useAgent()
  const { data: allTeams, isLoading: teamsLoading } = useQuery(teamsQuery())
  const { data: assigned, isLoading: assignedLoading } = useAgentTeams()

  const [selected, setSelected] = useState<string[]>([])

  // Seed the selection from the agent's current teams once they load.
  useEffect(() => {
    if (assigned) setSelected(assigned.map((t) => t.id))
  }, [assigned])

  const save = useMutation({
    mutationFn: () => api.agents.setTeams(agentId, selected),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: agentKeys.teams(agentId) })
      toast.success('teams updated')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not update teams'),
  })

  const remove = useMutation({
    mutationFn: () => api.agents.remove(agentId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: agentKeys.all })
      toast.success('agent deregistered')
      navigate({ to: '/agents' })
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : 'could not deregister agent'),
  })

  const loading = teamsLoading || assignedLoading

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>teams</CardTitle>
          <CardDescription>
            assign this agent to teams. members of a team can see and manage it.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-8 w-24 rounded-full" />
              ))}
            </div>
          ) : (
            <TeamMultiSelect
              teams={allTeams ?? []}
              value={selected}
              onChange={setSelected}
              disabled={save.isPending}
            />
          )}
          <div className="flex justify-end">
            <Button size="sm" onClick={() => save.mutate()} disabled={loading || save.isPending}>
              save
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="border-destructive/30">
        <CardHeader>
          <CardTitle>danger zone</CardTitle>
          <CardDescription>
            deregistering removes this agent from the control plane. it will re-appear if it checks
            in again.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ConfirmDialog
            trigger={
              <Button variant="destructive" size="sm" disabled={remove.isPending}>
                <Trash2 />
                deregister agent
              </Button>
            }
            title="deregister agent"
            description={
              <>
                this removes <span className="font-medium">{agent?.name ?? 'this agent'}</span> from
                the control plane. this cannot be undone.
              </>
            }
            confirmLabel="deregister"
            onConfirm={() => remove.mutateAsync()}
          />
        </CardContent>
      </Card>
    </div>
  )
}
