import { useCallback, useMemo } from 'react'
import {
  useQueries,
  useQuery,
  type QueryObserverResult,
  type UseMutationResult,
} from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { api, isTransportError } from '@/lib/api'
import type { Agent, Task } from '@/lib/api/types'
import { agentsQuery } from '@/features/agents/queries'
import { describe, nothingWouldChange, summarise } from '@/features/agents/dryrun'
import { StateReport } from '@/features/agents/components/StateReport'
import { dryRunPhase, taskInFlight } from '@/features/profiles/profiles'
import { subtextClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import { HintTooltip } from '@/components/HintTooltip'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'

// The body of ProfileDryRunDialog: the per-agent polls and the aggregated
// reading. A module of its own so it can be loaded on demand - see the dialog
// for why, and for what the trigger keeps.
//
// The polls live here rather than beside the mutation, and that moves when they
// run: Radix unmounts DialogContent on close, so a closed dialog no longer
// re-asks the controlplane every second per agent for a report nobody is
// looking at. The previews themselves stay in the dialog, so reopening it picks
// the same tasks back up from the cache instead of fanning out a second run.

// A finished task never changes again, so it is fresh forever: reopening the
// dialog on a completed run reads the cache rather than firing one request per
// agent to be told the same thing. An in-flight one is always stale, which is
// what the 1s refetchInterval below relies on.
const taskStaleTime = (query: { state: { data?: Task } }) =>
  query.state.data && !taskInFlight(query.state.data.status) ? Infinity : 0

// How many agent names an outcome's hint lists before it falls back to a count:
// a change that lands on the whole fleet is hundreds of hostnames, and a
// tooltip that tall covers the diff it is meant to annotate.
const NAME_PREVIEW = 12

// agent id -> name, off the fleet list the profile page already holds. Module
// level so `select` keeps one identity and the map is rebuilt only when the
// fleet changes, not on every render of the dialog.
const namesById = (agents: Agent[]) => new Map(agents.map((agent) => [agent.id, agent.name]))

// The outcome's agents as names, the way the operator knows their hosts. The
// endpoint answers in ids, which is what the badge's native `title` used to
// print - a run of uuids that told nobody which machines a change would touch.
// An id stays where the fleet has no name for it (still loading, or an agent
// deregistered since), so the list is never shorter than the count it explains.
function agentNames(ids: string[], names: Map<string, string> | undefined): string {
  const shown = ids.slice(0, NAME_PREVIEW).map((id) => names?.get(id) ?? id)
  const rest = ids.length - shown.length
  return rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(', ')
}

export function ProfileDryRunResults({
  previews,
  start,
}: {
  // agentId -> taskId, as `POST /profiles/{id}/test` answered.
  previews: Record<string, string>
  start: UseMutationResult<Record<string, string>, Error, void>
}) {
  const agentIds = useMemo(() => Object.keys(previews), [previews])

  // `combine` rather than mapping the results inline: useQueries memoises its
  // output on the combine function and the query results, so with a stable
  // combine the reports array - and the summarise pass over every agent's report
  // below - only change when a task actually changes, not on every render of
  // the dialog around it.
  const combine = useCallback(
    (results: QueryObserverResult<Task>[]) =>
      agentIds.map((agentId, index) => ({ agentId, task: results[index]?.data })),
    [agentIds],
  )

  const reports = useQueries({
    queries: Object.entries(previews).map(([agentId, taskId]) => ({
      queryKey: ['tasks', 'detail', taskId],
      queryFn: ({ signal }) => api.tasks.get(taskId, { signal }),
      // Stop polling once the task is terminal, so a finished run goes quiet.
      // Through taskInFlight rather than "not completed and not failed": a
      // status this build has never heard of read as still-running, and the
      // dialog then re-asked for a finished task every second for as long as it
      // stayed open. See profiles.ts.
      refetchInterval: (query: { state: { data?: Task } }) =>
        query.state.data && !taskInFlight(query.state.data.status) ? false : 1000,
      staleTime: taskStaleTime,
      meta: { agentId },
    })),
    combine,
  })

  // The same query the profile page polls, so this is a cache read and a
  // second observer rather than a second request.
  const { data: names } = useQuery({ ...agentsQuery(), select: namesById })

  const total = reports.length
  const summary = useMemo(() => summarise(reports), [reports])

  const phase = dryRunPhase({
    starting: start.isPending,
    failed: start.isError,
    agents: total,
    returned: summary.returned,
  })
  const busy = phase === 'starting' || phase === 'running'

  // aria-busy on the element whose content is being swapped, so assistive tech
  // knows the counts below are not the final ones.
  return (
    <div aria-busy={busy}>
      {busy ? (
        <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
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
                    <span className="min-w-0 break-words text-sm">{describe(outcome, total)}</span>
                    {/* Which agents, without listing 43 of them: the count is
                        the headline and the names are in the hint. A
                        HintTooltip rather than the badge's native `title`,
                        which no keyboard or screen reader could reach and
                        which ignored the console's tooltip preference. */}
                    <HintTooltip
                      underline={false}
                      hint={agentNames(outcome.agents, names)}
                      contentClassName="max-w-sm break-words"
                      className="ml-auto shrink-0"
                    >
                      <Badge variant="secondary" className="font-normal tabular-nums">
                        {outcome.agents.length} agent{outcome.agents.length === 1 ? '' : 's'}
                      </Badge>
                    </HintTooltip>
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
  )
}
