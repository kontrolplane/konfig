import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { agentKeys } from '@/lib/queries/agents'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useAgent, useAgentId } from '../agent'

export function View() {
  const agentId = useAgentId()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const { data: agent } = useAgent()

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

  return (
    <div className="space-y-6">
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
