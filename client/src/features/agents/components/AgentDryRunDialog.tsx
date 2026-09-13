import { useState } from 'react'
import { FlaskConical } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { TestReport, useTestTask } from '@/features/agents/components/TestReport'

// A "dry run" button for an agent: dispatches a test of the agent's current
// effective desired state, then polls the returned task and shows its per-
// resource report (would change / unchanged / …) in a dialog.
export function AgentDryRunDialog({ agentId }: { agentId: string }) {
  const [open, setOpen] = useState(false)
  const [taskId, setTaskId] = useState<string | undefined>()
  const [starting, setStarting] = useState(false)

  // Gated on `open`. Closing the dialog only flipped `open`; `taskId` stayed
  // set, so the poll kept firing every 1500ms until the task reached a terminal
  // state - and this component lives in the header actions of every agent tab,
  // so the polling outlived the dialog on a page the operator had moved on from.
  const { data: task, isLoading } = useTestTask(open ? taskId : undefined)

  async function start() {
    setStarting(true)
    setTaskId(undefined)
    setOpen(true)
    try {
      const dispatched = await api.agents.test(agentId)
      setTaskId(dispatched.id)
    } catch (err) {
      setOpen(false)
      toast.error(err instanceof Error ? err.message : 'could not start dry run')
    } finally {
      setStarting(false)
    }
  }

  return (
    <>
      <Button variant="outline" size="sm" onClick={start} disabled={starting}>
        <FlaskConical />
        dry run
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        {/* As wide as the task-detail dialog: a dry run's report carries a
            unified diff per changed file, which a small dialog cannot show. */}
        <DialogContent className="sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>dry run</DialogTitle>
            <DialogDescription>
              previews what would change if this agent's desired state were applied now. nothing is
              modified.
            </DialogDescription>
          </DialogHeader>
          <TestReport task={task} isLoading={starting || isLoading} />
        </DialogContent>
      </Dialog>
    </>
  )
}
