import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { api } from '@/lib/api'
import type { Task } from '@/lib/api/types'
import { StateReport } from '@/features/agents/components/StateReport'
import { taskOutcome } from '@/features/agents/converge'

// Poll a single task until it reaches a terminal state. Dry-run tests dispatch a
// task whose result (or error, on failure) is a multi-line per-resource report.
// The hook ships with the component that renders what it polls, so the dry-run
// dialog reaches for one module rather than two; fast refresh only tracks files
// of pure components, and a dev-time reload is cheaper than a module holding a
// nine-line hook.
// eslint-disable-next-line react-refresh/only-export-components
export function useTestTask(taskId: string | undefined) {
  return useQuery({
    queryKey: ['tasks', 'detail', taskId ?? ''],
    // Normalised the same way as the key above: `enabled` keeps this from ever
    // running without an id, so there is nothing here to assert away.
    queryFn: () => api.tasks.get(taskId ?? ''),
    enabled: Boolean(taskId),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'completed' || status === 'failed' ? false : 1500
    },
  })
}

// Renders the report body: a spinner while the task runs, the coloured report
// once it completes, or the error text (also a report) on failure.
export function TestReport({ task, isLoading }: { task: Task | undefined; isLoading: boolean }) {
  if (isLoading || !task || task.status === 'pending' || task.status === 'running') {
    return (
      // The dialog opens on this line and holds nothing else until the agent
      // answers, which on a busy fleet is several seconds. role="status"
      // announces it, so a screen reader is told the run is under way rather
      // than landing in a dialog that reads as empty.
      <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 aria-hidden className="size-4 animate-spin" />
        running dry run…
      </div>
    )
  }

  // A dry run that failed sends its report and its failure separately, the same
  // as a real converge, so reading the error on a failure would replace the
  // whole preview with the one line counting it.
  const { body: report, headline } = taskOutcome(task)
  if (!report) {
    // A task can reach a terminal state carrying neither result nor error (an
    // agent that dropped off mid-run), and a blank dialog reads as the console
    // having lost the report rather than never having been sent one.
    return (
      <p role="status" className="py-6 text-sm text-muted-foreground">
        the dry run finished without a report: the agent returned no output, so nothing is known
        about what would have changed.
      </p>
    )
  }

  return (
    <StateReport
      text={report}
      headline={headline}
      tone={task.status === 'failed' ? 'failed' : 'muted'}
      // Matches the task-detail dialog: a report now carries a unified diff per
      // changed file, and a shorter box scrolls one resource's diff out of sight.
      className="max-h-[28rem]"
    />
  )
}
