import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import type { Task } from '@/lib/api/types'
import { cn } from '@/lib/utils'

// Poll a single task until it reaches a terminal state. Dry-run tests dispatch a
// task whose result (or error, on failure) is a multi-line per-resource report.
export function useTestTask(taskId: string | undefined) {
  return useQuery({
    queryKey: ['tasks', 'detail', taskId ?? ''],
    queryFn: () => api.tasks.get(taskId!),
    enabled: Boolean(taskId),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'completed' || status === 'failed' ? false : 1500
    },
  })
}

// Colour a single report line by its verdict: pending changes stand out (amber),
// no-ops recede (muted), and failures read as destructive.
function lineClass(line: string): string {
  const l = line.toLowerCase()
  if (l.includes('would change') || l.includes('would install') || l.includes('changed'))
    return 'text-amber-600 dark:text-amber-500'
  if (l.includes('unchanged')) return 'text-muted-foreground'
  if (l.includes('error') || l.includes('failed')) return 'text-destructive'
  return ''
}

// Renders the report body: a spinner while the task runs, the coloured report
// once it completes, or the error text (also a report) on failure.
export function TestReport({ task, isLoading }: { task: Task | undefined; isLoading: boolean }) {
  if (isLoading || !task || task.status === 'pending' || task.status === 'running') {
    return (
      <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        running dry run…
      </div>
    )
  }

  const report = task.status === 'failed' ? task.error : task.result
  if (!report) {
    return <p className="py-6 text-sm text-muted-foreground">no report returned.</p>
  }

  return (
    <pre
      className={cn(
        'max-h-80 overflow-auto rounded-lg p-3 font-mono text-xs',
        task.status === 'failed' ? 'bg-destructive/10' : 'bg-muted/50',
      )}
    >
      {report.split('\n').map((line, i) => (
        <div key={i} className={lineClass(line)}>
          {line || ' '}
        </div>
      ))}
    </pre>
  )
}
