import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { agentKeys } from '@/features/agents/queries'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useAgent, useAgentId } from '../agent'

export function View() {
  const agentId = useAgentId()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  // Loading and not-found are handled by the detail layout, which only renders
  // this tab once the agent has resolved; the fallback just keeps the confirm
  // copy readable if the cache is evicted mid-session.
  const { data: agent } = useAgent()
  const agentName = agent?.name || 'this agent'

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
      {/* The card is ring-tinted, not border-tinted: Card draws its outline with
          ring-1, so a border colour alone never shows up. */}
      <Card className="ring-destructive/30">
        <CardHeader>
          {/* The tab's own section heading, under the agent name (h1) that the
              detail layout renders, so the levels do not skip. */}
          <CardTitle>
            <h2>danger zone</h2>
          </CardTitle>
          <CardDescription>
            deregistering removes this agent, its task history, and its desired state from the
            control plane. an agent that is still running enrols again on its next check-in if it
            still holds the organisation's agent token.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ConfirmDialog
            trigger={
              <Button variant="destructive" size="sm" disabled={remove.isPending}>
                <Trash2 aria-hidden />
                deregister agent
              </Button>
            }
            title="deregister agent"
            description={
              <>
                {/* break-words so a long hostname cannot push the dialog wider
                    than the viewport. */}
                this removes <strong className="font-medium break-words">{agentName}</strong>, its
                task history, and its desired state. this cannot be undone.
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
