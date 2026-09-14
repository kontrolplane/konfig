import { useState } from 'react'
import { useMutation, useQueries } from '@tanstack/react-query'
import { FlaskConical, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { Task } from '@/lib/api/types'
import { describe, summarise } from '@/features/agents/dryrun'
import { StateReport } from '@/features/agents/components/StateReport'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

// A fleet-wide dry run, aggregated.
//
// `POST /profiles/{id}/test` has fanned a dry run out to every matching agent
// since phase 2 and nothing called it, because the raw answer is unreadable: the
// question is "a PR is open, 43 hosts match, does this change 43 motd files or
// restart 43 nginxes", and 43 near-identical reports do not answer it.
//
// So identical outcomes collapse into one row with a count, and the host whose
// diff differs becomes its own row - which is the host worth looking at, and the
// one a list of 43 reports buries.
//
// One poll per agent, which is what the endpoint hands back: agentId -> taskId.

export function ProfileDryRunDialog({ profileId, name }: { profileId: string; name: string }) {
  const [open, setOpen] = useState(false)
  const [previews, setPreviews] = useState<Record<string, string>>({})

  const start = useMutation({
    mutationFn: () => api.profiles.test(profileId),
    onSuccess: setPreviews,
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not start the dry run'),
  })

  const results = useQueries({
    queries: Object.entries(previews).map(([agentId, taskId]) => ({
      queryKey: ['tasks', 'detail', taskId],
      queryFn: () => api.tasks.get(taskId),
      // Stop polling once the task is terminal, so a finished run goes quiet.
      refetchInterval: (query: { state: { data?: Task } }) =>
        query.state.data?.status === 'completed' || query.state.data?.status === 'failed'
          ? false
          : 1000,
      meta: { agentId },
    })),
  })

  const reports = Object.keys(previews).map((agentId, index) => ({
    agentId,
    task: results[index]?.data,
  }))
  const total = reports.length
  const summary = summarise(reports)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next && Object.keys(previews).length === 0) start.mutate()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <FlaskConical aria-hidden className="size-4" />
          dry run
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>dry run: {name}</DialogTitle>
          <DialogDescription>
            what this profile would change on every agent it matches. nothing is written.
          </DialogDescription>
        </DialogHeader>

        {start.isPending || (total > 0 && summary.returned === 0) ? (
          <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            {total > 0 ? `running on ${total} agent${total === 1 ? '' : 's'}…` : 'starting…'}
          </div>
        ) : total === 0 ? (
          <p role="status" className="py-6 text-sm text-muted-foreground">
            no online agent matches this profile, so there is nothing to preview.
          </p>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {summary.returned} of {total} agent{total === 1 ? '' : 's'} reported
              {summary.failed.length > 0 && (
                <>
                  {' · '}
                  <span className="text-destructive">
                    {summary.failed.length} failed to run the preview
                  </span>
                </>
              )}
            </p>

            {summary.outcomes.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                nothing would change: every resource is already in its desired state.
              </p>
            ) : (
              <ul className="space-y-3">
                {summary.outcomes.map((outcome) => (
                  <li
                    key={`${outcome.resource}-${outcome.verdict}-${outcome.agents[0]}`}
                    className="rounded-xl border border-border"
                  >
                    <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                      <span className="text-sm">{describe(outcome, total)}</span>
                      {/* Which agents, without listing 43 of them: the count is
                          the headline and the names are on hover. */}
                      <Badge
                        variant="secondary"
                        className="ml-auto shrink-0 font-normal"
                        title={outcome.agents.join(', ')}
                      >
                        {outcome.agents.length} agent{outcome.agents.length === 1 ? '' : 's'}
                      </Badge>
                    </div>
                    {outcome.diff && (
                      <div className="border-t border-border px-4 py-3">
                        {/* One diff per distinct content, not per agent. */}
                        <StateReport
                          text={`${outcome.resource}: ${outcome.verdict}\n${outcome.diff}`}
                          tone="muted"
                          className="max-h-[18rem]"
                        />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
