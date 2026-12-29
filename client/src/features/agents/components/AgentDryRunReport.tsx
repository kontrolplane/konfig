import { TestReport, useTestTask } from '@/features/agents/components/TestReport'

// The body of the agent dry-run dialog: the poll for the dispatched task and the
// report it renders. A module of its own so AgentDryRunDialog can load it
// lazily - see the note there for why - and the poll moves in with it.
//
// Living inside the dialog body means the poll lives exactly as long as the
// dialog is open. It used to sit on the header trigger, which is mounted on
// every tab of every agent page, so closing the dialog on a dry run that had not
// finished left a 1.5s poll running behind the page until the agent answered,
// for a report nobody could see any more. Nothing is lost by stopping it: the
// dialog only reopens through a fresh dispatch, which clears the old task id
// first.
//
// `isLoading`, not `isPending`, and TestReport's own note says why: the query
// is gated on `enabled`, and a disabled query sits at `isPending: true`
// forever, so v5's `isLoading` is the flag that means "a request is in flight"
// here. `isError` is passed through - without it a failed poll left `task`
// undefined with nothing in flight, and the report claimed a dry run was
// still running when nothing was.
export function AgentDryRunReport({
  taskId,
  starting,
}: {
  taskId: string | undefined
  // The dispatch itself is still on the wire, which TestReport reads as the
  // same "in flight" as a poll.
  starting: boolean
}) {
  const { data: task, isLoading, isError } = useTestTask(taskId)
  return <TestReport task={task} isLoading={starting || isLoading} isError={isError} />
}
