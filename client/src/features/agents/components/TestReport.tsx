import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Loader2 } from 'lucide-react'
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
    queryFn: ({ signal }) => api.tasks.get(taskId ?? '', { signal }),
    enabled: Boolean(taskId),
    refetchInterval: (query) => {
      const status = query.state.data?.status
      return status === 'completed' || status === 'failed' ? false : 1500
    },
  })
}

// Renders the report body: a spinner while the task runs, the coloured report
// once it completes, or the error text (also a report) on failure.
//
// A dry run that failed sends its report and its failure separately, the same
// as a real converge, so reading the error on a failure would replace the whole
// preview with the one line counting it.
//
// A task can reach a terminal state carrying neither result nor error (an agent
// that dropped off mid-run), and a blank dialog reads as the console having
// lost the report rather than never having been sent one.
//
// `isLoading` is the caller's flag and is deliberately not renamed to
// `isPending`: the query above is gated on `enabled`, and a disabled query sits
// at `isPending: true` forever, so v5's `isLoading` (`isPending && isFetching`)
// is the one that actually means "a request is in flight" here. It covers the
// dispatch too - AgentDryRunReport passes `starting || isLoading` - which is why
// it is one boolean rather than the query object.
//
// `isError` is separate and optional because the dialog does not pass it yet: a
// poll that fails leaves `task` undefined with `isLoading` false, which fell
// into the spinner below and left a dialog claiming a dry run was still running
// when nothing was running at all. Until the caller passes it, that reading is
// still reachable - see the note in the report for this pass.
export function TestReport({
  task,
  isLoading,
  isError = false,
}: {
  task: Task | undefined
  isLoading: boolean
  isError?: boolean
}) {
  // §1's order, and the reason the error branch sits above the spinner: `task`
  // is undefined both while the poll is in flight and once it has failed, so
  // the `!task` test below swallows a failed request and reports it as a run
  // still in progress. `!isLoading` is the other half of that - a request that
  // is in flight again outranks the error it is retrying, because the dialog is
  // asking, not reporting - and it is what keeps the two conditions from being
  // two spinner branches with an error wedged between them.
  if (isError && !task && !isLoading) {
    return (
      // Not a live region: this is content the reader navigates to (§2), and
      // the polling is over by the time it renders.
      //
      // `max-w-2xl` is a measure, not a cap on the text: the dialog this sits
      // in is `sm:max-w-5xl` because a report carries a unified diff per
      // changed file, and at that width a two-sentence explanation renders as
      // ~110 characters a line - seen in a laptop render of this branch. The
      // report below wants every pixel; a sentence does not.
      <p className="flex max-w-2xl items-start gap-2 py-6 text-sm text-muted-foreground">
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
        the dry run could not be read back: the request to the controlplane failed. the run itself
        may still have happened, so the agent's task history is the place to check.
      </p>
    )
  }

  if (isLoading || !task || task.status === 'pending' || task.status === 'running') {
    return (
      // The dialog opens on this line and holds nothing else until the agent
      // answers, which on a busy fleet is several seconds. role="status"
      // announces it, so a screen reader is told the run is under way rather
      // than landing in a dialog that reads as empty.
      //
      // A dispatched task nobody has picked up and a task an agent is executing
      // are different facts, and they read the same at ten seconds in: one is
      // waiting on the fleet, the other is waiting on one host. The dialog said
      // "running dry run" for both, which is a claim about a run that may not
      // have started.
      <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
        {task?.status === 'pending'
          ? 'dispatched. waiting for the agent to pick up the dry run…'
          : 'running dry run…'}
      </div>
    )
  }

  const { body: report, headline } = taskOutcome(task)
  if (!report) {
    return (
      // The same measure, for the same reason (see the error branch above).
      <p role="status" className="max-w-2xl py-6 text-sm text-muted-foreground">
        the dry run finished without a report: the agent returned no output, so nothing is known
        about what would have changed.
      </p>
    )
  }

  return (
    <>
      {/* The report's own arrival is announced for the same reason the spinner
          is. Landing it silently left a screen reader on "running dry run…"
          with no way to learn that it had finished - the half of §2 this file
          had right in one branch and missing in this one. One node for the
          surface, not one per resource row. */}
      <p role="status" className="sr-only">
        {task.status === 'failed'
          ? 'the dry run failed. its report follows.'
          : 'the dry run finished. its report follows.'}
      </p>
      <StateReport
        text={report}
        headline={headline}
        tone={task.status === 'failed' ? 'failed' : 'muted'}
        // Matches the task-detail dialog: a report now carries a unified diff per
        // changed file, and a shorter box scrolls one resource's diff out of sight.
        // `max-h-112` is that same height written as a step on the spacing scale
        // rather than as the arbitrary value §3 bans, and it is the step the task
        // dialog and the events feed's panes both name.
        className="max-h-112"
      />
    </>
  )
}
