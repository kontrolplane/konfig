import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Copy, Eye, EyeOff } from 'lucide-react'
import { api, isTransportError } from '@/lib/api'
import { isManager } from '@/lib/api/types'
import { organisationKeys, agentTokenQuery } from '@/features/access/queries'
import { userQuery } from '@/features/account/queries'
import { copyToClipboard } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { SettingsSection } from '@/components/SettingsSection'
import { ConfirmDialog } from '@/components/ConfirmDialog'

// The organisation's agent enrolment token.
//
// What this field is and is not, because the distinction decides the whole
// design: it is a *re-readable* org credential, not a secret shown once. GET
// /organisation/agent-token answers it to any authenticated member
// (pkg/handlers/authorisation_test.go, readRoutes), every agent in the fleet is
// configured with the same string, and the console can therefore render it
// again on every visit.
//
// So the reveal toggle is protection against a shoulder or a screen share, and
// nothing more. `type="password"` masks the glyphs; the value is still a real
// value on a real input, which is what lets copy work without revealing. It is
// not a claim that the token is out of reach of anyone who can already read it
// from the API. Nothing here writes it anywhere that outlives the field - no
// `title`, no `data-` attribute, no hidden mirror - so masked is the only state
// the token has other than shown.
export function AgentTokenSection() {
  const queryClient = useQueryClient()
  const { data: me } = useQuery(userQuery())
  const manager = isManager(me?.role)
  const token = useQuery(agentTokenQuery())

  const [revealed, setRevealed] = useState(false)

  const regenerateToken = useMutation({
    mutationFn: () => api.organisation.regenerateAgentToken(),
    onSuccess: (r) => {
      // The controlplane's answer, written straight in rather than invalidated:
      // this is the one token the operator may never see again if the write
      // lands and the refetch does not, and it is not an optimistic guess -
      // it is the value the POST returned.
      queryClient.setQueryData(organisationKeys.agentToken, r.agent_token)
      // Back to masked. A rotation in front of someone is exactly when the
      // field should not still be showing its contents, and the previous
      // version left `revealed` wherever the operator had put it.
      setRevealed(false)
      toast.success('agent token regenerated')
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : 'could not regenerate token'),
  })

  return (
    <SettingsSection
      title="agent enrolment token"
      description="set this as an agent's AGENT_TOKEN to enrol it in this organisation."
    >
      {token.isPending ? (
        /* A skeleton in the field's own shape, rather than the field itself with
           nothing in it: an empty box reads as "this organisation has no token
           yet" while the request is still out, which is the same wrong reading
           the error branch below exists to avoid. */
        <div aria-busy className="space-y-1.5">
          <Label>token</Label>
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 min-w-0 flex-1" />
            <span role="status" className="sr-only">
              loading the agent token
            </span>
          </div>
        </div>
      ) : token.isError ? (
        /* A failed fetch is not an unissued token: a blank field would read as
           "this organisation has no token yet", sending the operator to
           regenerate one and breaking every agent still holding the real one.
           Regenerating is withheld here for the same reason. */
        <p className="py-2 text-sm text-muted-foreground">
          could not load the agent token.{' '}
          {isTransportError(token.error)
            ? 'the controlplane could not be reached; check that it is running and that you are online.'
            : 'the request to the controlplane failed; reload to try again.'}
        </p>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="agent_token">token</Label>
          {/* Wraps on a phone rather than pushing three buttons off the edge of
              the card: the row is an input plus up to three controls, which is
              the widest thing on this page at 375px. */}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="agent_token"
              readOnly
              type={revealed ? 'text' : 'password'}
              value={token.data}
              className="min-w-48 flex-1 font-mono text-ui"
              onFocus={(e) => e.target.select()}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label={revealed ? 'hide the agent token' : 'reveal the agent token'}
              aria-pressed={revealed}
              onClick={() => setRevealed((v) => !v)}
            >
              {revealed ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              {revealed ? 'hide' : 'reveal'}
            </Button>
            {/* Named for what it copies, not just "copy": three buttons sit in
                this row and a screen reader reading them in turn would hear the
                same word for two of them. copyToClipboard toasts, and sonner
                announces, so the confirmation is spoken as well as shown. */}
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-label="copy the agent token"
              onClick={() => copyToClipboard(token.data, 'token copied')}
            >
              <Copy aria-hidden />
              copy
            </Button>
            {manager && (
              /* Destructive trigger, not outline: this revokes fleet-wide
                 enrolment rather than editing a field. */
              <ConfirmDialog
                title="regenerate agent token"
                description="the old token stops working immediately: any host still configured with it can no longer enrol. agents that have already enrolled keep their organisation."
                confirmLabel="regenerate"
                pendingLabel="regenerating…"
                onConfirm={() => regenerateToken.mutateAsync()}
                trigger={
                  <Button type="button" size="sm" variant="destructive">
                    regenerate
                  </Button>
                }
              />
            )}
          </div>
        </div>
      )}
    </SettingsSection>
  )
}
