import { useState } from 'react'
import { useMutation, useQueries } from '@tanstack/react-query'
import { FlaskConical, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api, isTransportError } from '@/lib/api'
import type { Task } from '@/lib/api/types'
import { describe, nothingWouldChange, summarise } from '@/features/agents/dryrun'
import { StateReport } from '@/features/agents/components/StateReport'
import { dryRunPhase, taskInFlight } from '@/features/profiles/profiles'
import { subtextClass } from '@/components/typography'
import { cn } from '@/lib/utils'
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
//
// There is deliberately no confirm button in here. A dry run dispatches nothing
// and writes nothing, so opening the dialog starts it; the thing that *does*
// apply config is the converge button beside the trigger, and that one goes
// through ConfirmDialog. Do not add a primary action here without moving the
// auto-start out of `onOpenChange` first, or the two will race.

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
      // Through taskInFlight rather than "not completed and not failed": a
      // status this build has never heard of read as still-running, and the
      // dialog then re-asked for a finished task every second for as long as it
      // stayed open. See profiles.ts.
      refetchInterval: (query: { state: { data?: Task } }) =>
        query.state.data && !taskInFlight(query.state.data.status) ? false : 1000,
      meta: { agentId },
    })),
  })

  const reports = Object.keys(previews).map((agentId, index) => ({
    agentId,
    task: results[index]?.data,
  }))
  const total = reports.length
  const summary = summarise(reports)

  const phase = dryRunPhase({
    starting: start.isPending,
    failed: start.isError,
    agents: total,
    returned: summary.returned,
  })
  const busy = phase === 'starting' || phase === 'running'

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        // `!start.isPending` as well as "no previews yet": closing and reopening
        // the dialog while the fan-out was still in flight fired a second
        // fleet-wide run against the same profile, because the first had not
        // written its previews yet. Two runs is not just wasted work - the
        // second response replaces the first, so the tasks the dialog is
        // polling are orphaned and the counts read low forever.
        if (next && !start.isPending && Object.keys(previews).length === 0) start.mutate()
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
          {/* data-verbatim on the name: index.css lowercases `dialog-title` as
              chrome, and the profile's own name is not chrome. Without it a
              profile called `Web-Tier` was announced here as `web-tier`, which
              is the console misreporting the thing the operator is about to act
              on. The words around it stay lowercase, which is why the attribute
              is on a span rather than on the title. */}
          <DialogTitle>
            dry run: <span data-verbatim>{name}</span>
          </DialogTitle>
          <DialogDescription>
            what this profile would change on every agent it matches. nothing is written.
          </DialogDescription>
        </DialogHeader>

        {/* aria-busy on the element whose content is being swapped, so assistive
            tech knows the counts below are not the final ones. */}
        <div aria-busy={busy}>
          {busy ? (
            <div
              role="status"
              className="flex items-center gap-2 py-6 text-sm text-muted-foreground"
            >
              <Loader2 aria-hidden className="size-4 animate-spin" />
              {total > 0 ? `running on ${total} agent${total === 1 ? '' : 's'}…` : 'starting…'}
            </div>
          ) : phase === 'failed' ? (
            // Not a live region: the mutation already announced itself through
            // sonner, and a second announcement of the same sentence reads it
            // out twice. The panel is here so the dialog does not sit open
            // contradicting the toast - it used to fall through to the
            // no-agents reading, which blames the operator's selector for a
            // request that never landed.
            <div className="space-y-3 py-6">
              <p className="text-sm font-medium">the dry run could not be started</p>
              <p className={subtextClass}>
                {isTransportError(start.error)
                  ? 'the controlplane is unreachable, so nothing was dispatched.'
                  : 'the controlplane refused the request, so nothing was dispatched.'}
              </p>
              {/* The message verbatim: lib/api keeps a 4xx body as the API wrote
                  it and replaces a 5xx with a generic line, so re-wording it
                  here would either lose the only specific thing on screen or
                  invent a cause. */}
              {start.error instanceof Error && (
                <p className={cn(subtextClass, 'break-words')}>{start.error.message}</p>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={start.isPending}
                aria-busy={start.isPending}
                onClick={() => start.mutate()}
              >
                try again
              </Button>
            </div>
          ) : phase === 'nothing-matches' ? (
            <p className={cn(subtextClass, 'py-6')}>
              no online agent matches this profile, so there is nothing to preview.
            </p>
          ) : (
            <div className="space-y-4">
              <p className={cn(subtextClass, 'flex flex-wrap items-center gap-x-1')}>
                <span className="tabular-nums">
                  {summary.returned} of {total} agent{total === 1 ? '' : 's'} reported
                </span>
                {summary.failed.length > 0 && (
                  <>
                    <span aria-hidden className="text-muted-foreground/40">
                      &middot;
                    </span>
                    <span className="text-destructive">
                      {summary.failed.length} failed to run the preview
                    </span>
                  </>
                )}
                {/* Counted on screen rather than folded into the outcomes, for
                    the reason `unreadable` exists at all: an agent that answered
                    in a shape this build cannot read has still said something,
                    and leaving it out of the header is how "nothing would
                    change" got said on its behalf. */}
                {summary.unreadable.length > 0 && (
                  <>
                    <span aria-hidden className="text-muted-foreground/40">
                      &middot;
                    </span>
                    <span>
                      {summary.unreadable.length} answered in a shape this console could not read
                    </span>
                  </>
                )}
              </p>

              {/* nothingWouldChange rather than `outcomes.length === 0`, which is
                  the check dryrun.ts exports it to stop a caller re-deriving: a
                  fleet where every agent failed, or every answer was unreadable,
                  also holds no outcomes - and this sentence told an operator
                  their fleet was in sync on exactly that evidence. */}
              {nothingWouldChange(summary) ? (
                <p className={subtextClass}>
                  nothing would change: every resource is already in its desired state.
                </p>
              ) : summary.outcomes.length === 0 ? (
                <p className={subtextClass}>
                  no agent returned a report this console could read, so what this would change is
                  unknown.
                </p>
              ) : (
                <ul className="space-y-3">
                  {summary.outcomes.map((outcome) => (
                    <li
                      key={`${outcome.resource}-${outcome.verdict}-${outcome.agents[0]}`}
                      className="rounded-xl border border-border"
                    >
                      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                        {/* min-w-0 and break-words: a resource id carries a
                            templated path, and a failed verdict carries the
                            command's stderr, so this is the longest unbroken
                            string in the dialog. Pinned to max-content it made
                            the dialog itself scroll sideways. */}
                        <span className="min-w-0 break-words text-sm">
                          {describe(outcome, total)}
                        </span>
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
                          {/* One diff per distinct content, not per agent.
                              max-h-72 is the scale step for the 18rem this used
                              to spell out as an arbitrary value; StateReport
                              scrolls inside its own box, so a long diff never
                              grows the dialog. */}
                          <StateReport
                            text={`${outcome.resource}: ${outcome.verdict}\n${outcome.diff}`}
                            tone="muted"
                            className="max-h-72"
                          />
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
