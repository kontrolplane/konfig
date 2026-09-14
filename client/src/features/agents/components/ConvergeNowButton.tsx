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
//
// Nothing here is optimistic, deliberately. A converge is dispatched over NATS
// and the host then does real work - install a package, restart a unit - so the
// only thing known at the moment this resolves is that the controlplane accepted
// the request. Writing "converged" into the cache and rolling it back on failure
// would be a rollback of a claim that was never true in the first place: there
// is no failure to roll back, because the request succeeded and the *converge*
// is what is still in flight. So the toast says "converging", the cache is
// invalidated by prefix, and the agent's own five-second task poll delivers the
// outcome when there is one.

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
      // By prefix, off the key factory. agentKeys.all is ['agents'] and every
      // per-agent read hangs under it (detail, tasks, state, the roll-ups), so
      // one invalidation refreshes the task list this converge is about to
      // appear in. A hand-built key here compiles, renders, and silently stops
      // refreshing - which is what features/query-keys.test.ts exists for.
      queryClient.invalidateQueries({ queryKey: agentKeys.all })
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not start the converge'),
  })

  if (!isManager(account?.role)) return null

  return (
    <ConfirmDialog
      // The title names the host, not just the verb: this control also appears
      // on a profile page, where "converge now" alone does not say whether one
      // machine or four hundred are about to be dispatched to.
      title={`converge ${label}`}
      // Not destructive, and the tone says so. A converge applies what git
      // already declares and destroys nothing, so a red confirm button would be
      // colour claiming a severity the action does not have.
      tone="default"
      description={
        <>
          re-apply the desired state to <strong>{label}</strong> now, instead of waiting for the
          next drift check. this changes no configuration: it applies what your git source already
          declares.
        </>
      }
      confirmLabel="converge"
      pendingLabel="converging…"
      // mutateAsync, not mutate, and this is the whole in-flight story.
      //
      // `mutate` returns void, so ConfirmDialog's `await onConfirm()` resolved
      // on the next microtask: the dialog closed and re-enabled itself while the
      // request was still on the wire, which is a window in which a second Enter
      // dispatches a second converge to a live host. Handing it the promise keeps
      // the dialog open, both buttons disabled and the confirm aria-busy for as
      // long as the dispatch actually takes, and lets it surface a rejection in
      // place rather than closing over it. The toast above still fires; the
      // dialog's inline line is for the reader whose focus is inside it.
      onConfirm={() => converge.mutateAsync()}
      trigger={
        <Button
          variant="outline"
          size="sm"
          // aria-busy beside disabled, the pair §2 asks of any control running a
          // mutation: disabled alone says the button cannot be pressed and not
          // why, so a screen reader hears an unavailable control rather than one
          // that is already working.
          disabled={converge.isPending}
          aria-busy={converge.isPending}
        >
          <Play aria-hidden className="size-4" />
          {converge.isPending ? 'converging…' : 'converge now'}
        </Button>
      }
    />
  )
}
