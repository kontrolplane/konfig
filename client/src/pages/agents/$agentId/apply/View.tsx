import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Send } from 'lucide-react'
import { api } from '@/lib/api'
import { agentKeys } from '@/lib/queries/agents'
import type { ApplyFormat } from '@/lib/api/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { useAgentId } from '../agent'

const EXAMPLE_HCL = `file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig"
  mode    = "0644"
}

package "curl" {
  ensure = "present"
}

service "cron" {
  ensure = "running"
}
`

export function View() {
  const agentId = useAgentId()
  const queryClient = useQueryClient()

  const [format, setFormat] = useState<ApplyFormat>('hcl')
  const [config, setConfig] = useState('')

  const apply = useMutation({
    mutationFn: () => api.agents.apply(agentId, format, config),
    onSuccess: async (tasks) => {
      // The apply dispatched tasks and replaced the desired state; refresh both tabs.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: agentKeys.tasks(agentId) }),
        queryClient.invalidateQueries({ queryKey: agentKeys.state(agentId) }),
      ])
      toast.success(`${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'} dispatched`)
    },
    // A 400 carries the parser's own error text; show it as-is.
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not apply config'),
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>apply config</CardTitle>
        <CardDescription>
          declare the desired state for this agent. applying parses the document and dispatches a
          task per resource.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            apply.mutate()
          }}
        >
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="apply-format">format</Label>
            <Select value={format} onValueChange={(v) => setFormat(v as ApplyFormat)}>
              <SelectTrigger id="apply-format" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="hcl">hcl</SelectItem>
                <SelectItem value="yaml">yaml</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Textarea
            value={config}
            onChange={(e) => setConfig(e.target.value)}
            placeholder={EXAMPLE_HCL}
            spellCheck={false}
            className="min-h-72 font-mono text-xs"
          />
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={apply.isPending || config.trim() === ''}>
              <Send />
              apply
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}
