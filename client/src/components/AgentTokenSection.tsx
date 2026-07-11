import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Copy, Eye, EyeOff } from 'lucide-react'
import { api } from '@/lib/api'
import { isManager } from '@/lib/api/types'
import { organisationKeys, agentTokenQuery } from '@/lib/queries/organisation'
import { userQuery } from '@/lib/queries/user'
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
  const { data: agentToken } = useQuery(agentTokenQuery())

  const [revealed, setRevealed] = useState(false)

  const regenerateToken = useMutation({
    mutationFn: () => api.organisation.regenerateAgentToken(),
    onSuccess: (r) => {
      queryClient.setQueryData(organisationKeys.agentToken, r.agent_token)
      toast.success('agent token regenerated')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not regenerate token'),
  })

  return (
    <SettingsSection
      title="agent enrolment token"
      description="set this as an agent's AGENT_TOKEN to enrol it in this organisation."
    >
      <div className="space-y-1.5">
        <Label>token</Label>
        <div className="flex items-center gap-2">
          <Input
            readOnly
            type={revealed ? 'text' : 'password'}
            value={agentToken ?? ''}
            className="font-mono text-xs"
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
            {revealed ? <EyeOff /> : <Eye />}
            {revealed ? 'hide' : 'reveal'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!agentToken}
            onClick={() => copyToClipboard(agentToken ?? '', 'token copied')}
          >
            <Copy />
            copy
          </Button>
          {manager && (
            <ConfirmDialog
              title="regenerate agent token"
              description="regenerate the enrolment token? the old token stops working immediately; already-enrolled agents keep their organisation."
              confirmLabel="regenerate"
              onConfirm={() => regenerateToken.mutateAsync()}
              trigger={
                <Button type="button" size="sm" variant="outline">
                  regenerate
                </Button>
              }
            />
          )}
        </div>
      </div>
    </SettingsSection>
  )
}
