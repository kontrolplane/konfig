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
//
// Manager-only on the server; hiding it for a member is the honest UI for that
// rather than showing a button that answers 403.

export function ConvergeNowButton({
  agentId,
  profileId,
  label,
  count,
}: {
  agentId?: string
  profileId?: string
  // What the confirmation names, so the dialog says "web-01" or "web servers"
  // rather than an id the reader has to resolve.
  label: string
  // How many hosts a fan-out will reach, when the caller knows.
  //
  // A profile converge used to confirm with "re-apply the desired state to web
  // servers now" and stop there - the operator was never told whether that was
  // three machines or four hundred, and the count only arrived afterwards in the
  // success toast, which is one dispatch too late to be a decision. The number
  // was already on the page that asks (the profile's matched agents), it just
  // never reached the dialog. Omitted for a single agent, where `label` is the
  // host and "all 1 agents" would be worse than nothing.
  count?: number
}) {
  const { account } = useAuth()
  const queryClient = useQueryClient()

  const converge = useMutation<Task | { converged: number }>({
    mutationFn: () =>
      agentId ? api.agents.converge(agentId) : api.profiles.converge(profileId ?? ''),
    // A profile converge answers with how many agents it reached, which is the
    // number worth repeating back: "converged" alone leaves an operator
    // wondering whether the selector matched anything at all.
    onSuccess: (result) => {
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

  if (!isManager(account?.role)) return null

  return (
    <ConfirmDialog
      title="converge now"
      description={
        <>
          re-apply the desired state to{' '}
          {count === undefined ? (
            <strong>{label}</strong>
          ) : (
            <>
              {/* The scale first, then what selected it: "all 412 agents
                  matching web servers" is a sentence an operator can decline. */}
              all {count} agent{count === 1 ? '' : 's'} matching <strong>{label}</strong>
            </>
          )}{' '}
          now, instead of waiting for the next drift check. this changes no configuration: it
          applies what your git source already declares.
        </>
      }
      confirmLabel="converge"
      // Not destructive. ConfirmDialog's default red confirm sat directly under
      // copy reading "this changes no configuration" - the same red the console
      // uses to delete a profile - so the button and the sentence above it
      // contradicted each other, and the signal that red means irreversible got
      // diluted by the one action here that reverses nothing.
      confirmVariant="default"
      // mutateAsync, not mutate: `mutate` returns undefined, so ConfirmDialog's
      // `await onConfirm()` resolved on the next tick and the dialog closed
      // before the request had left. Its pending state - the whole reason the
      // buttons disable - was never reached, and a 403 or a dropped connection
      // arrived as a toast over a dialog that had already closed as though it
      // had succeeded. Now it holds while the fan-out is dispatched.
      onConfirm={() => converge.mutateAsync()}
      trigger={
        <Button variant="outline" size="sm" disabled={converge.isPending}>
          <Play aria-hidden className="size-4" />
          converge now
        </Button>
      }
    />
  )
}
