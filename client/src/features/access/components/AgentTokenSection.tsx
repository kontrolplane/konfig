import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Copy, Eye, EyeOff } from 'lucide-react'
import { api } from '@/lib/api'
import { isManager } from '@/lib/api/types'
import { organisationKeys, agentTokenQuery } from '@/features/access/queries'
import { userQuery } from '@/features/account/queries'
import { copyToClipboard } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SettingsSection } from '@/components/SettingsSection'
import { ConfirmDialog } from '@/components/ConfirmDialog'

// The organisation's agent enrolment token. It is a secret, so it is hidden
// behind a reveal toggle by default; copy and regenerate work without revealing.
export function AgentTokenSection() {
  const queryClient = useQueryClient()
  const { data: me } = useQuery(userQuery())
  const manager = isManager(me?.role)
  const { data: agentToken, isError: tokenFailed } = useQuery(agentTokenQuery())

  const [revealed, setRevealed] = useState(false)

  const regenerateToken = useMutation({
    mutationFn: () => api.organisation.regenerateAgentToken(),
    onSuccess: (r) => {
      queryClient.setQueryData(organisationKeys.agentToken, r.agent_token)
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
      {tokenFailed ? (
        /* A failed fetch is not an unissued token: a blank field would read as
           "this organisation has no token yet", sending the operator to
           regenerate one and breaking every agent still holding the real one.
           Regenerating is withheld here for the same reason. */
        <p className="py-2 text-sm text-muted-foreground">
          could not load the agent token. the request to the controlplane failed; reload to try
          again.
        </p>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="agent_token">token</Label>
          <div className="flex items-center gap-2">
            <Input
              id="agent_token"
              readOnly
              type={revealed ? 'text' : 'password'}
              value={agentToken ?? ''}
              className="font-mono text-ui"
              onFocus={(e) => e.target.select()}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!agentToken}
              aria-label={revealed ? 'hide token' : 'reveal token'}
              onClick={() => setRevealed((v) => !v)}
            >
              {revealed ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              {revealed ? 'hide' : 'reveal'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!agentToken}
              onClick={() => copyToClipboard(agentToken ?? '', 'token copied')}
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
