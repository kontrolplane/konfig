import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Play } from 'lucide-react'
import { api } from '@/lib/api'
import { agentKeys } from '@/lib/queries/agents'
import type { Task, TaskStatus } from '@/lib/api/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusBadge } from '@/components/StatusBadge'
import { useAgentId } from '../agent'

const isDone = (status: TaskStatus) => status === 'completed' || status === 'failed'

// A session-only entry: the command we ran and the task it created.
interface HistoryEntry {
  command: string
  taskId: string
}

// Polls a single task until it reaches a terminal status, then renders its
// output. Rendered per active/most-recent task below the input.
function TaskResult({ command, taskId }: HistoryEntry) {
  const { data: task } = useQuery({
    queryKey: ['tasks', taskId],
    queryFn: () => api.tasks.get(taskId),
    // Stop polling once the task is done.
    refetchInterval: (query) => (query.state.data && isDone(query.state.data.status) ? false : 1500),
  })

  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="flex items-center justify-between gap-4 border-b border-border bg-muted/30 px-3 py-2">
        <code className="truncate text-xs">$ {command}</code>
        {task ? (
          <StatusBadge status={task.status} />
        ) : (
          <span className="text-xs text-muted-foreground">pending</span>
        )}
      </div>
      <Output task={task} />
    </div>
  )
}

function Output({ task }: { task?: Task }) {
  if (!task || !isDone(task.status)) {
    return <div className="px-3 py-2 text-xs text-muted-foreground">running…</div>
  }
  const text = task.error || task.result
  if (!text) {
    return <div className="px-3 py-2 text-xs text-muted-foreground">no output.</div>
  }
  return (
    <pre
      className={
        task.error
          ? 'overflow-x-auto px-3 py-2 font-mono text-xs text-destructive'
          : 'overflow-x-auto px-3 py-2 font-mono text-xs'
      }
    >
      {text}
    </pre>
  )
}

export function View() {
  const agentId = useAgentId()
  const queryClient = useQueryClient()

  const [command, setCommand] = useState('')
  const [history, setHistory] = useState<HistoryEntry[]>([])

  const run = useMutation({
    mutationFn: (cmd: string) => api.agents.createTask(agentId, cmd),
    onSuccess: (task, cmd) => {
      // Prepend so the newest run is on top; the task tab shares its cache.
      setHistory((prev) => [{ command: cmd, taskId: task.id }, ...prev])
      queryClient.invalidateQueries({ queryKey: agentKeys.tasks(agentId) })
      setCommand('')
    },
    onError: (err) => toast.error(err instanceof Error ? err.message : 'could not run command'),
  })

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>run command</CardTitle>
          <CardDescription>
            dispatch a one-off shell command to this agent and watch its output.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const cmd = command.trim()
              if (cmd) run.mutate(cmd)
            }}
          >
            <span className="text-muted-foreground">$</span>
            <input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="uname -a"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className="h-8 flex-1 rounded-lg border border-input bg-transparent px-2.5 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
            <Button type="submit" size="sm" disabled={run.isPending || command.trim() === ''}>
              <Play />
              run
            </Button>
          </form>
        </CardContent>
      </Card>

      {history.length > 0 && (
        <div className="space-y-2">
          {history.map((entry) => (
            <TaskResult key={entry.taskId} {...entry} />
          ))}
        </div>
      )}
    </div>
  )
}
