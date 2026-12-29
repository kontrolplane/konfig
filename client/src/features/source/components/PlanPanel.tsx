import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { AlertTriangle, GitCompareArrows, Loader2 } from 'lucide-react'

import { api, isTransportError } from '@/lib/api'
import { PlanResult } from '@/features/source/components/PlanResult'
import { planHeadline } from '@/features/source/plan'
import { DetailSection } from '@/components/Detail'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
//
// The report itself renders in PlanResult, which is a separate module so the
// "a plan reports names and never contents" assertion can be made against it
// with a report handed straight in; the reasoning is at the top of that file.
export function PlanPanel({ branch }: { branch: string }) {
  const [ref, setRef] = useState(branch)

  const plan = useMutation({
    mutationFn: (target: string) => api.plan.ref(target),
  })

  const report = plan.data

  return (
    <DetailSection label="plan a ref">
      <Card className="gap-0 space-y-4 p-4">
        <p className="text-ui text-muted-foreground">
          what a branch, tag or commit would change across the fleet. nothing is dispatched and no
          agent is contacted; resource names are reported, never their contents.
        </p>

        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            // The pending guard is here as well as on the button. A disabled
            // default button already blocks implicit submission in every
            // browser that follows the spec, which is the only reason one plan
            // per click held - and a plan is a full clone plus a render per
            // agent, so a second one arriving mid-flight is minutes of the
            // controlplane's time and a result that replaces the one being read.
            if (plan.isPending) return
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
              // A ref is an identifier: `Feature/x` autocapitalised or
              // autocorrected on a phone is a branch that does not exist.
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          <Button type="submit" disabled={!ref.trim() || plan.isPending} aria-busy={plan.isPending}>
            <GitCompareArrows aria-hidden />
            {plan.isPending ? 'planning' : 'plan'}
          </Button>
        </form>

        {/* The in-flight state as a line on the page, not only as a button
            label. A plan clones the ref and renders every matching agent's
            state, so on a real fleet this is tens of seconds during which the
            panel would otherwise look exactly like a panel nobody had clicked -
            and the previous report is deliberately hidden while it runs, so
            there is nothing else on screen to say work is happening.
            Not itself the live region: see the one below. */}
        {plan.isPending && (
          <p className="flex items-center gap-2 text-ui text-muted-foreground">
            <Loader2 aria-hidden className="size-3.5 animate-spin" />
            cloning the ref and rendering each agent's state. this takes as long as a clone.
          </p>
        )}

        {/* The surface's one announcement, mounted for the panel's whole life
            so its text *changes* rather than arriving with the element - a live
            region inserted already holding its message is skipped by more than
            one screen reader, which is what the pending line above used to be.
            It also carries the half that was never announced at all: the plan
            finishing. Tens of seconds after the click, the report replaced the
            spinner in silence, and a screen-reader user had to go looking for
            whether anything had happened. The headline is the plan in one line
            and is names and counts only, so the report's no-contents contract
            holds here too. A failure is not repeated: the Alert below is
            role="alert" and says it in full. */}
        <p role="status" className="sr-only">
          {plan.isPending
            ? `planning ${plan.variables}`
            : report
              ? `plan of ${report.ref} finished: ${planHeadline(report)}`
              : ''}
        </p>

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
            <AlertTitle>
              {/* Two different fixes, so two different titles. A transport
                  failure means the request never reached the controlplane, so
                  the ref is not what to check; anything else is the
                  controlplane's answer about this ref. §12's isTransportError
                  is what makes the distinction available at all - it used to
                  arrive as "TypeError: Failed to fetch". */}
              {isTransportError(plan.error)
                ? 'could not reach the controlplane'
                : 'could not plan this ref'}
            </AlertTitle>
            <AlertDescription>
              {/* Kept verbatim: a plan's 4xx body is git's own message (a ref
                  that does not exist, a konfig.hcl that will not parse) and is
                  the answer, not a detail. Wrapped rather than overflowed,
                  because this text is what gets pasted into a ticket. */}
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
