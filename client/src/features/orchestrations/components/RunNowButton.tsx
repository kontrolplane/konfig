import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Play } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { isManager, type Orchestration } from '@/lib/api/types'
import { useAuth } from '@/lib/auth'
import { orchestrationKeys } from '@/features/orchestrations/queries'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Button } from '@/components/ui/button'

// "Run now": start this orchestration, from the page that describes it.
//
// The controlplane has served POST /orchestrations/{id}/run since the feature
// landed and `api.orchestrations.run` has existed in the client wrapper with
// zero call sites - dead code sitting next to a console whose answer to "run
// this workflow" was to go and open a terminal.
//
// It writes no configuration, in the same sense the converge button does not:
// the steps, their order and their selectors are what the git source already
// declares, and this only asks for them to be executed now instead of when a
// schedule next fires. Manager-only on the server (RequireManager on the
// route), so a member is shown no button rather than one that answers 403.
//
// The confirmation is not ceremony: a run fans arbitrary functions across tiers
// of the fleet, one step at a time, and there is no undo once a wave is on a
// host. The dialog names the workflow and how many steps it is about to run.
export function RunNowButton({ orchestration }: { orchestration: Orchestration }) {
  const { account } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const run = useMutation({
    mutationFn: () => api.orchestrations.run(orchestration.id),
    // The run record exists the moment the controlplane answers (every step
    // pending), so the useful thing to do with it is go there: the operator
    // wanted to watch this run, and the run page is the one surface that polls
    // it step by step.
    onSuccess: (started) => {
      toast.success(`running ${orchestration.name}`)
      queryClient.invalidateQueries({ queryKey: orchestrationKeys.runs })
      navigate({ to: '/orchestration-runs/$runId', params: { runId: started.id } })
    },
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not start the run'),
  })

  if (!isManager(account?.role)) return null

  const steps = orchestration.steps.length

  return (
    <ConfirmDialog
      title="run now"
      description={
        <>
          run <strong>{orchestration.name}</strong> now: {steps} step{steps === 1 ? '' : 's'}, one
          at a time, each fanning its function out to the agents its selector matches. this changes
          no configuration - it executes what your git source already declares.
        </>
      }
      confirmLabel="run"
      onConfirm={() => run.mutateAsync()}
      trigger={
        <Button variant="outline" size="sm" disabled={run.isPending}>
          <Play aria-hidden className="size-4" />
          run now
        </Button>
      }
    />
  )
}
