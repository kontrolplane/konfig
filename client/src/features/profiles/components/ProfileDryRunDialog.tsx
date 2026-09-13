import { useMemo, useState } from 'react'
import { useMutation, useQueries, useQuery } from '@tanstack/react-query'
import { FlaskConical, Loader2, RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import type { Task } from '@/lib/api/types'
import { agentsQuery } from '@/features/agents/queries'
import { describe, summarise } from '@/features/agents/dryrun'
import { StateReport } from '@/features/agents/components/StateReport'
import { HintTooltip } from '@/components/HintTooltip'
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
// Those ids are the whole answer to "which host", so the fleet is read here to
// turn them into names: the row that exists to single out one machine used to
// identify it as `3f2a...-9c1e`, and the hosts that failed to run the preview
// were not named at all.

export function ProfileDryRunDialog({ profileId, name }: { profileId: string; name: string }) {
  const [open, setOpen] = useState(false)
  const [previews, setPreviews] = useState<Record<string, string>>({})

  const { data: agents } = useQuery(agentsQuery())
  const names = useMemo(
    () => new Map((agents ?? []).map((agent) => [agent.id, agent.name])),
    [agents],
  )
  // A host the fleet list does not carry (deregistered mid-run, or the list
  // simply has not landed) keeps its id rather than being dropped: a shortened
  // uuid is a poor name and still better than a row that names nothing.
  const nameOf = (agentId: string) => names.get(agentId) ?? `${agentId.slice(0, 8)}…`

  const start = useMutation({
    mutationFn: () => api.profiles.test(profileId),
    onSuccess: setPreviews,
    onError: (error) =>
      toast.error(error instanceof Error ? error.message : 'could not start the dry run'),
  })

  // One array, read twice: the queries and the reports were two lists that only
  // happened to line up by index, with the agent smuggled through `meta` and
  // then re-derived from key order anyway.
  const entries = Object.entries(previews)

  const results = useQueries({
    queries: entries.map(([, taskId]) => ({
      queryKey: ['tasks', 'detail', taskId],
      queryFn: () => api.tasks.get(taskId),
      // Stop polling once the task is terminal, so a finished run goes quiet.
      refetchInterval: (query: { state: { data?: Task } }) =>
        query.state.data?.status === 'completed' || query.state.data?.status === 'failed'
          ? false
          : 1000,
    })),
  })

  const reports = entries.map(([agentId], index) => ({ agentId, task: results[index]?.data }))
  const total = reports.length
  const summary = summarise(reports)
  // Tasks whose *fetch* failed, as opposed to dry runs that ran and failed:
  // these never reach `summarise`, so without this the "running on N agents…"
  // spinner stayed up for the rest of the dialog's life.
  const unreadable = results.filter((result) => result.isError).length
  const running = start.isPending || summary.returned + unreadable < total

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next && entries.length === 0) start.mutate()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <FlaskConical aria-hidden className="size-4" />
          dry run
        </Button>
      </DialogTrigger>
      {/* The dialog is centred and translated, so it has no height of its own to
          be bounded by: a profile declaring a dozen resources across 43 hosts
          grew taller than the viewport with both ends unreachable. */}
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-5xl">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              {/* data-verbatim: the chrome rule lowercases a dialog title, and
                  half of this one is a name somebody else chose. */}
              <DialogTitle>
                dry run: <span data-verbatim>{name}</span>
              </DialogTitle>
              <DialogDescription>
                what this profile would change on every agent it matches. nothing is written.
              </DialogDescription>
            </div>
            {/* Re-running was only possible by reloading the page: the dialog
                started a run the first time it opened and then showed that same
                run forever, so after a push an operator was reading a preview of
                the previous commit with nothing on screen saying so. */}
            <Button
              variant="outline"
              size="sm"
              className="mr-6 shrink-0"
              disabled={start.isPending}
              onClick={() => start.mutate()}
            >
              <RotateCw aria-hidden className={running ? 'animate-spin' : undefined} />
              run again
            </Button>
          </div>
        </DialogHeader>

        {/* One live region around every branch. The spinner used to be the only
            thing that was ever announced: it was unmounted the moment the first
            agent reported, so a screen-reader user heard "running on 43 agents…"
            and then nothing - not the count as it climbed, not the outcomes. */}
        <div aria-live="polite" aria-busy={running} className="space-y-4">
          {start.isError ? (
            /* A failed request is not an empty fleet. This branch used to fall
               through to "no online agent matches this profile", which blames
               the fleet for a request that never arrived - and sends an operator
               to fix a selector that was never wrong. */
            <div className="py-6 text-sm">
              <p className="font-medium">could not start the dry run</p>
              <p className="mt-1 text-muted-foreground">
                {start.error instanceof Error
                  ? start.error.message
                  : 'the controlplane did not answer.'}{' '}
                nothing was written; use run again to retry.
              </p>
            </div>
          ) : start.isPending || (total > 0 && summary.returned === 0 && unreadable === 0) ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 aria-hidden className="size-4 animate-spin" />
              {total > 0 ? `running on ${total} agent${total === 1 ? '' : 's'}…` : 'starting…'}
            </div>
          ) : total === 0 ? (
            <p className="py-6 text-sm text-muted-foreground">
              no online agent matches this profile, so there is nothing to preview.
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {summary.returned} of {total} agent{total === 1 ? '' : 's'} reported
                {summary.failed.length > 0 && (
                  <>
                    {' · '}
                    {/* Named, not counted: "2 failed to run the preview" is the
                        one line in the dialog an operator has to act on, and
                        without the hosts there is nothing to act on. */}
                    <span className="text-destructive">
                      {summary.failed.length} failed to run the preview (
                      {summary.failed.map(nameOf).join(', ')})
                    </span>
                  </>
                )}
                {unreadable > 0 && (
                  <>
                    {' · '}
                    <span className="text-warning">
                      could not read {unreadable} preview{unreadable === 1 ? '' : 's'}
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
                            the headline and the names are in the hint. Through
                            HintTooltip rather than a native `title`, which is
                            pointer-only - so the names behind a one-host row,
                            the row this dialog exists to surface, were
                            unreachable from the keyboard. */}
                        <HintTooltip
                          underline={false}
                          className="ml-auto shrink-0"
                          hint={
                            <span className="break-words">
                              {outcome.agents.map(nameOf).join(', ')}
                            </span>
                          }
                        >
                          <Badge variant="secondary" className="font-normal">
                            {outcome.agents.length} agent{outcome.agents.length === 1 ? '' : 's'}
                          </Badge>
                        </HintTooltip>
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
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
