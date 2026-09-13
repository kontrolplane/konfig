import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, GitCompareArrows } from 'lucide-react'

import { api } from '@/lib/api'
import type { PlanReport } from '@/lib/api/types'
import {
  ACTIONS,
  type ChangeTotals,
  changeCounts,
  changeTotals,
  orderedChanges,
  planHeadline,
  planIsClean,
  planMarker,
  shortSha,
} from '@/features/source/plan'
import { DetailSection } from '@/components/Detail'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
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
// PLAN_ANCHOR is how the sync confirmation points at this panel: "plan this ref
// first" has to land somewhere, and the panel is further down the same page.
export const PLAN_ANCHOR = 'plan-a-ref'

export function PlanPanel({ branch }: { branch: string }) {
  const [ref, setRef] = useState(branch)

  const plan = useMutation({
    mutationFn: (target: string) => api.plan.ref(target),
  })

  const report = plan.data

  return (
    <DetailSection label="plan a ref">
      <Card id={PLAN_ANCHOR} className="gap-0 space-y-4 p-4 scroll-mt-24">
        <p className="text-ui text-muted-foreground">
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
          // Alert rather than the hand-typed destructive box this used to be: the
          // same block was written here and again for the git error on the page
          // around it, with a different radius and a different padding, so one
          // screen showed the same bad news in two shapes. role="alert" because
          // this appears in answer to something the operator just did.
          <Alert variant="destructive" role="alert">
            <AlertTriangle aria-hidden />
            <AlertTitle>could not plan this ref</AlertTitle>
            <AlertDescription>
              <p className="whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed">
                {plan.error instanceof Error ? plan.error.message : 'the request failed'}
              </p>
            </AlertDescription>
          </Alert>
        )}

        {report && !plan.isPending && <PlanResult report={report} />}
      </Card>
    </DetailSection>
  )
}

function PlanResult({ report }: { report: PlanReport }) {
  const clean = planIsClean(report)

  // A plan of a whole fleet is a few hundred agents and most of them have
  // nothing to say, so a bordered block each buried the answer under a page of
  // tiny mono with no way to skip it. The agents with something to report are
  // kept; the rest collapse to a count, and what is left scrolls in a region of
  // its own rather than growing the page without bound.
  const reporting = report.agents.filter((agent) => agent.error || agent.changes.length > 0)
  const quiet = report.agents.length - reporting.length

  const totals = changeTotals(report)

  return (
    <div className="space-y-3">
      {/* role="status" because the headline *is* the answer, and it used to
          arrive silently: a screen-reader user pressed "plan", heard aria-busy
          drop off the button, and was told nothing else. The error path next to
          it was already announced; the success path was not. */}
      <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {clean ? (
          // Tokens, not raw palette: text-emerald-600 has no dark variant, so
          // this tick was near-invisible on the dark surface it usually sits on.
          <CheckCircle2 aria-hidden className="size-4 shrink-0 text-success" />
        ) : (
          <GitCompareArrows aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="font-medium">{planHeadline(report)}</span>
        {/* The resource totals, beside the agent count: "3 of 12 agents would
            change" says nothing about whether this commit deletes forty files. */}
        <TotalBadges totals={totals} />
        <code className="text-ui text-muted-foreground" title={report.sha}>
          {report.ref}
          {report.sha ? ` (${shortSha(report.sha)})` : ''}
        </code>
      </p>

      {clean && (
        <p className="text-ui text-muted-foreground">
          every agent is already converged to this ref.
        </p>
      )}

      {reporting.length > 0 && (
        <div
          tabIndex={0}
          role="region"
          aria-label="planned changes by agent"
          className="focus-ring max-h-96 space-y-3 overflow-y-auto rounded-lg"
        >
          {reporting.map((agent) => (
            // Card rather than the hand-typed rounded/bordered div this was: it
            // was a Card with the border dialled down to /60, which is a second
            // shape for the same surface. The tokens are used at the values they
            // were contrast-checked at (see the note at index.css:121).
            <Card key={agent.agent_id} className="gap-0 p-3">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="font-mono text-ui font-medium">{agent.agent_id}</span>
                {/* The outcome badge family the rest of the console reports with,
                    rather than a muted "2 added, 1 changed" that reads as a
                    footnote next to the agent it belongs to. */}
                <TotalBadges totals={changeCounts(agent.changes)} />
              </p>

              {/* An agent whose state would not render is a finding, not an
                  omission: this ref would fail to converge on this host. */}
              {agent.error ? (
                <p className="mt-2 whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed text-destructive">
                  {agent.error}
                </p>
              ) : (
                <ul className="mt-2 space-y-0.5">
                  {orderedChanges(agent).map((change) => (
                    // The resource id is the content a reviewer is here to read,
                    // so it is foreground text: it used to be muted at the same
                    // weight as the "N unchanged" footnote below it, which then
                    // had to reach for /60 to sit lower still. Only the marker
                    // and the footnote are muted now.
                    <li key={change.id} className="font-mono text-2xs text-foreground">
                      <span
                        aria-hidden
                        className={
                          change.action === 'added'
                            ? 'text-success'
                            : change.action === 'removed'
                              ? 'text-destructive'
                              : 'text-warning'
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
                    <li className="pt-1 text-2xs text-muted-foreground">
                      {agent.unchanged} unchanged
                    </li>
                  )}
                </ul>
              )}
            </Card>
          ))}
        </div>
      )}

      {/* Only when the plan is not clean: the clean line above already says the
          same thing about every agent in the report. */}
      {!clean && quiet > 0 && (
        <p className="text-ui text-muted-foreground">
          {quiet} {quiet === 1 ? 'agent has' : 'agents have'} nothing to change on this ref.
        </p>
      )}
    </div>
  )
}

// added / removed / changed as the console's outcome badges, omitting any zero.
//
// Both the plan-wide total and each agent's summary render through this, so the
// headline and the rows are counted and coloured by one rule; the badge variants
// are the ones badge.tsx defines for exactly this (success / error / warning),
// which is what stops a call site hand-writing outcome colour again.
const BADGE_VARIANT = {
  added: 'success',
  removed: 'error',
  changed: 'warning',
} as const

function TotalBadges({ totals }: { totals: ChangeTotals }) {
  const present = ACTIONS.filter((action) => totals[action] > 0)
  if (present.length === 0) return null

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {present.map((action) => (
        <Badge key={action} variant={BADGE_VARIANT[action]}>
          {totals[action]} {action}
        </Badge>
      ))}
    </span>
  )
}
