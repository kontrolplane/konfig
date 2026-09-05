import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, GitCompareArrows } from 'lucide-react'

import { api } from '@/lib/api'
import type { PlanReport } from '@/lib/api/types'
import {
  changeSummary,
  orderedChanges,
  planHeadline,
  planIsClean,
  planMarker,
  shortSha,
} from '@/features/source/plan'
import { DetailSection } from '@/components/Detail'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

// "plan a ref": what a commit would change across the fleet, before it merges.
//
// `POST /plan` and `konfig plan` both existed, and the console - the surface
// built for reading diffs - could not show one, so the answer to "what does this
// branch do" was only available to whoever had the CLI. It sits on the source
// page because a plan is a question about the git source, and because the branch
// it defaults to is right here.
//
// Nothing is dispatched: the controlplane renders each agent's would-be state
// and diffs it against the state that agent was last sent. So this is safe to
// run against production from a browser, which is why it is not manager-gated
// when nothing else on this page that writes is ungated.
export function PlanPanel({ branch }: { branch: string }) {
  const [ref, setRef] = useState(branch)

  const plan = useMutation({
    mutationFn: (target: string) => api.plan.ref(target),
  })

  const report = plan.data

  return (
    <DetailSection label="plan a ref">
      <Card className="gap-0 space-y-4 p-4">
        <p className="text-[13px] text-muted-foreground">
          what a branch, tag or commit would change across the fleet. nothing is dispatched and no
          agent is contacted; resource names are reported, never their contents.
        </p>

        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            if (ref.trim()) plan.mutate(ref.trim())
          }}
        >
          <div className="min-w-48 flex-1 space-y-1.5">
            <Label htmlFor="plan-ref">ref</Label>
            <Input
              id="plan-ref"
              placeholder="a branch, tag or sha"
              value={ref}
              onChange={(event) => setRef(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={!ref.trim() || plan.isPending} aria-busy={plan.isPending}>
            <GitCompareArrows aria-hidden />
            {plan.isPending ? 'planning' : 'plan'}
          </Button>
        </form>

        {/* A ref that will not clone or will not parse is the most useful plan
            result there is, so it is reported as one rather than as a toast that
            disappears. */}
        {plan.isError && (
          <div className="space-y-1.5 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
            <p className="flex items-center gap-2 text-sm font-medium text-destructive">
              <AlertTriangle aria-hidden className="size-4 shrink-0" /> could not plan this ref
            </p>
            <p className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-destructive/90">
              {plan.error instanceof Error ? plan.error.message : 'the request failed'}
            </p>
          </div>
        )}

        {report && !plan.isPending && <PlanResult report={report} />}
      </Card>
    </DetailSection>
  )
}

function PlanResult({ report }: { report: PlanReport }) {
  const clean = planIsClean(report)

  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {clean ? (
          <CheckCircle2 aria-hidden className="size-4 shrink-0 text-emerald-600" />
        ) : (
          <GitCompareArrows aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="font-medium">{planHeadline(report)}</span>
        <code className="text-xs text-muted-foreground" title={report.sha}>
          {report.ref}
          {report.sha ? ` (${shortSha(report.sha)})` : ''}
        </code>
      </p>

      {clean && (
        <p className="text-[13px] text-muted-foreground">
          every agent is already converged to this ref.
        </p>
      )}

      {report.agents.map((agent) => (
        <div key={agent.agent_id} className="rounded-lg border border-border/60 p-3">
          <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="font-mono text-xs font-medium">{agent.agent_id}</span>
            <span className="text-xs text-muted-foreground">{changeSummary(agent)}</span>
          </p>

          {/* An agent whose state would not render is a finding, not an
              omission: this ref would fail to converge on this host. */}
          {agent.error ? (
            <p className="mt-2 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-destructive/90">
              {agent.error}
            </p>
          ) : (
            <ul className="mt-2 space-y-0.5">
              {orderedChanges(agent).map((change) => (
                <li key={change.id} className="font-mono text-[11px] text-muted-foreground">
                  <span
                    aria-hidden
                    className={
                      change.action === 'added'
                        ? 'text-emerald-600'
                        : change.action === 'removed'
                          ? 'text-destructive'
                          : 'text-amber-600'
                    }
                  >
                    {planMarker(change.action)}
                  </span>{' '}
                  {change.id}
                  {/* Spoken rather than left to the colour and the glyph. */}
                  <span className="sr-only"> {change.action}</span>
                </li>
              ))}
              {agent.unchanged > 0 && (
                <li className="pt-1 text-[11px] text-muted-foreground/60">
                  {agent.unchanged} unchanged
                </li>
              )}
            </ul>
          )}
        </div>
      ))}
    </div>
  )
}
