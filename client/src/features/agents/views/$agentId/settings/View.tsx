import { useNavigate } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Trash2 } from 'lucide-react'
import { api } from '@/lib/api'
import { agentKeys } from '@/features/agents/queries'
import { Button } from '@/components/ui/button'
import { SettingsSection } from '@/components/SettingsSection'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { useAgent, useAgentId } from '../agent'

// Loading and not-found are handled by the detail layout, which only renders
// this tab once the agent has resolved; the fallback just keeps the confirm
// copy readable if the cache is evicted mid-session.
export function View() {
  const agentId = useAgentId()
  const navigate = useNavigate()
  const queryClient = useQueryClient()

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
      {/* SettingsSection, like every other settings surface in the console.
          This tab hand-built the Card, header, title and description itself,
          with its own padding and no separator - so the one page an operator
          reaches to destroy something was the page that did not look like the
          rest of the settings. `tone` carries the danger-zone tint (a ring, not
          a border: Card draws its outline with ring-1, so a border colour alone
          never shows up), and `titleAs` puts the heading at the level under the
          agent name the detail layout renders as h1, instead of nesting a bare
          h2 inside a styled div and inheriting its type. */}
      <SettingsSection
        tone="destructive"
        titleAs="h2"
        title="danger zone"
        description="deregistering removes this agent, its task history, and its desired state from the controlplane. an agent that is still running enrols again on its next check-in if it still holds the organisation's agent token."
      >
        <ConfirmDialog
          trigger={
            <Button
              variant="destructive"
              size="sm"
              // aria-busy beside disabled, the pair §7 asks of any control with
              // a mutation in flight. The in-flight verb belongs on the confirm
              // button inside the dialog (`pendingLabel` below), not here: by
              // the time the request is running the dialog is over this button
              // and the operator is not looking at it.
              aria-busy={remove.isPending}
              disabled={remove.isPending}
            >
              <Trash2 aria-hidden />
              deregister agent
            </Button>
          }
          // The title names the machine, not just the verb. "deregister agent"
          // is not a question an operator with four hundred hosts open in four
          // hundred tabs can answer, and this is the one dialog in the console
          // whose wrong answer cannot be undone. The name repeats in the
          // description below, which is the right kind of redundancy here: the
          // title is what a screen reader announces on open, and the
          // description is what gets read second.
          title={`deregister ${agentName}`}
          // The wait is a round trip to the controlplane plus a cache
          // invalidation, so it is perceptible; §7 wants the label to say the
          // action is under way rather than leaving a greyed button that could
          // equally mean the click did not land.
          pendingLabel="deregistering"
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
      </SettingsSection>
    </div>
  )
}
