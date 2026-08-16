import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Play } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { isManager, type Task } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { agentKeys } from '@/features/agents/queries'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'

// "Converge now": re-apply what an agent (or a profile's agents) is already
// meant to be running, without waiting out the five-minute drift interval.
//
// Dropping ad-hoc config authoring from the console was right under the git
// thesis, and this does not walk it back: a converge **writes no
// configuration**. It re-applies the state git already declared, which is why
// every git-driven console has this button - argo calls it Sync, flux
// Reconcile - and why offering it costs nothing against the read-only rule.
//
// It sits beside the dry run so the sequence an operator actually wants,
// preview then apply, is one place rather than two.

export function ConvergeNowButton({
  agentId,
  profileId,
  label,
}: {
  agentId?: string
  profileId?: string
  // What the confirmation names, so the dialog says "web-01" or "web servers"
  // rather than an id the reader has to resolve.
  label: string
}) {
  const { account } = useAuth()
  const queryClient = useQueryClient()

  const converge = useMutation<Task | { converged: number }>({
    mutationFn: () =>
      agentId ? api.agents.converge(agentId) : api.profiles.converge(profileId ?? ''),
    onSuccess: (result) => {
      // A profile converge answers with how many agents it reached, which is the
      // number worth repeating back: "converged" alone leaves an operator
      // wondering whether the selector matched anything at all.
      const reached =
        result && typeof result === 'object' && 'converged' in result
          ? (result as { converged: number }).converged
          : undefined
      toast.success(
        reached === undefined
          ? `converging ${label}`
          : `converging ${reached} agent${reached === 1 ? '' : 's'}`,
      )
      queryClient.invalidateQueries({ queryKey: agentKeys.all })
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not start the converge'),
  })

  // Manager-only on the server; hiding it for a member is the honest UI for
  // that rather than showing a button that answers 403.
  if (!isManager(account?.role)) return null

  return (
    <ConfirmDialog
      title="converge now"
      description={
        <>
          re-apply the desired state to <strong>{label}</strong> now, instead of waiting for the
          next drift check. this changes no configuration: it applies what your git source already
          declares.
        </>
      }
      confirmLabel="converge"
      onConfirm={() => converge.mutate()}
      trigger={
        <Button variant="outline" size="sm" disabled={converge.isPending}>
          <Play aria-hidden className="size-4" />
          converge now
        </Button>
      }
    />
  )
}
