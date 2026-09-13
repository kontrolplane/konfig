import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Ban, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { isManager, type Job, type JobAgentResult } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { jobKeys } from '@/features/jobs/queries'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'

// The two things an operator wants from a job page and could not do from the
// console at all.
//
// The controlplane has served POST /jobs/{id}/rerun and POST /jobs/{id}/cancel
// since the fan-out landed, and neither reached the client. So the console's
// answer to "this run failed on 3 of 40 hosts" was to open a terminal, and its
// answer to "stop, the first wave is wrong" was to watch the remaining waves go
// out. Both are manager-gated on the server (RequireManager on both routes),
// so a member is shown no button rather than one that answers 403.
//
// Both go through ConfirmDialog with mutateAsync, like ConvergeNowButton: the
// dialog holds its pending state while the request is in flight rather than
// closing as though it had succeeded.

// How many failed hosts the dialog names before it starts counting. Three is
// enough to recognise the failure ("oh, the three database boxes") and short
// enough that forty of them do not push the confirm button off the dialog.
const NAMED = 3

// The failed hosts, by name where the list is short enough to read.
//
// Exported because it is the load-bearing half of the confirmation: "re-run 3
// agents" and "re-run web-03, web-07, db-01" are different decisions, and the
// second is the one that lets an operator notice the rerun is about to touch a
// host they did not expect.
export function failedSummary(failed: JobAgentResult[]): string {
  const names = failed.map((agent) => agent.agent_id)
  if (names.length === 0) return ''
  if (names.length <= NAMED) return names.join(', ')
  return `${names.slice(0, NAMED).join(', ')} and ${names.length - NAMED} more`
}

// What a cancel actually did, said in the controlplane's own terms.
//
// The handler is explicit that answering "cancelled" would be "a lie an
// operator acts on": it stops the waves that have not gone out, and the hosts
// already holding this job run it to completion and report back. So the success
// toast reports the number that were already dispatched rather than claiming
// the job stopped - an operator who reads "cancelled" and walks away from a
// half-applied fleet has been told the wrong thing by the console, not by the
// server.
export function cancelOutcome(alreadyDispatched: number): string {
  if (alreadyDispatched === 0) return 'cancelling: no agent had been sent this job yet'
  return `cancelling; ${alreadyDispatched} agent${
    alreadyDispatched === 1 ? '' : 's'
  } already had it and will still run it`
}

// Re-dispatch the function to the agents that failed, and to nobody else.
//
// This is the retry an operator actually wants after a partial fan-out: the
// server targets the failed agents by id rather than re-running the original
// selector, so a fleet that has changed since cannot pull in hosts the first
// run never touched, and the 397 that succeeded are left alone. The rerun is a
// new job rather than a mutation of this one, which is why the confirmation
// says so: the failed run stays in history as it happened.
export function RerunFailedButton({
  job,
  failed,
  count,
}: {
  job: Job
  // The failed results themselves, for the names. Empty when this page rendered
  // from a cached list row, which carries the roll-up but no per-agent array.
  failed: JobAgentResult[]
  // How many failed, from whichever of the two the server actually sent. The
  // gate is this rather than `failed.length` so the button does not disappear
  // on the one render where only the roll-up is in hand.
  count: number
}) {
  const { account } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const rerun = useMutation({
    mutationFn: () => api.jobs.rerun(job.id),
    // The answer is a new job record, and the new job is where the results of
    // the retry will land - so that is where the operator goes. Staying on the
    // old job would leave them watching a page that can no longer change.
    onSuccess: (result) => {
      const count = result.agents.length
      toast.success(`re-running ${count} agent${count === 1 ? '' : 's'}`)
      queryClient.invalidateQueries({ queryKey: jobKeys.all })
      navigate({ to: '/jobs/$jobId', params: { jobId: result.job.id } })
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not re-run this job'),
  })

  if (!isManager(account?.role)) return null
  if (count === 0) return null

  const names = failedSummary(failed)

  return (
    <ConfirmDialog
      title="re-run failed agents"
      description={
        <>
          re-dispatch <strong>{job.function}</strong> to the {count} agent
          {count === 1 ? '' : 's'} that failed, and to no others{names ? `: ${names}` : ''}. the
          agents that succeeded are not touched, and this job stays in history as it happened - the
          re-run is a new job.
        </>
      }
      confirmLabel="re-run"
      onConfirm={() => rerun.mutateAsync()}
      trigger={
        <Button variant="outline" size="sm" disabled={rerun.isPending}>
          <RotateCcw aria-hidden className="size-4" />
          re-run failed agents
        </Button>
      }
    />
  )
}

// Stop the waves that have not gone out yet.
//
// Named "stop remaining waves" rather than "cancel", and worded the same way in
// the dialog, because konfig cannot recall work already on a host. A button
// labelled cancel promises something the system structurally cannot do, and the
// moment it matters - a bad config halfway through a batched rollout - is
// exactly the moment an operator must not be told the fleet is safe when a wave
// is still applying.
export function CancelJobButton({ job }: { job: Job }) {
  const { account } = useAuth()
  const queryClient = useQueryClient()

  const cancel = useMutation({
    mutationFn: () => api.jobs.cancel(job.id),
    onSuccess: (result) => {
      toast.success(cancelOutcome(result.already_dispatched))
      queryClient.invalidateQueries({ queryKey: jobKeys.all })
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not stop this job'),
  })

  if (!isManager(account?.role)) return null
  if (job.complete) return null

  return (
    <ConfirmDialog
      title="stop remaining waves"
      description={
        <>
          stop the waves of <strong>{job.function}</strong> that have not gone out yet. konfig
          cannot recall work already on a host: any agent that has already been sent this job will
          still run it and still report its result here. this job stays in history either way.
        </>
      }
      confirmLabel="stop remaining waves"
      onConfirm={() => cancel.mutateAsync()}
      trigger={
        <Button variant="outline" size="sm" disabled={cancel.isPending}>
          <Ban aria-hidden className="size-4" />
          stop remaining waves
        </Button>
      }
    />
  )
}
