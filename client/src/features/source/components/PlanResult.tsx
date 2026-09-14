import { AlertTriangle, CheckCircle2, GitCompareArrows, HelpCircle } from 'lucide-react'

import type { PlanAgent, PlanReport } from '@/lib/api/types'
import {
  changeSummary,
  orderedChanges,
  planHeadline,
  planMarker,
  planVerdict,
  shortSha,
  type PlanVerdict,
} from '@/features/source/plan'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

// A plan report, rendered.
//
// It is its own module rather than a function at the bottom of PlanPanel for
// one reason that is worth the file: a plan is a security boundary, and the
// assertion that protects it - that nothing but a resource *name* reaches the
// markup - has to be made against this component with a report handed straight
// to it. A mutation's result cannot be seeded into a QueryClient the way a
// query's can, so while this lived inside the panel the only way to render a
// report in a test was to run the mutation, which needs a server.
//
// The contract it holds, and the reason the tests in PlanResult.test.tsx are
// written the way they are: `konfig plan` reports resources and never their
// contents, which is what makes a plan safe to paste into a pull request even
// when a change touches a sealed value. The controlplane resolves secrets to
// compute the diff (the baseline it compares against was dispatched with its
// secrets already open, so a sealed render would report a phantom change on
// every file that interpolates one) and then reduces the result to an id and a
// verb before it answers. This component renders the fields it names below and
// nothing else: no payload dump, no `title` carrying a body, no collapsed
// element, no `data-` attribute. "Hidden with CSS" is still in the page source
// and in every screenshot tool, so a hidden pane would be the same leak with a
// longer path to it.
const VERDICTS: Record<
  PlanVerdict,
  { badge: string; variant: 'success' | 'info' | 'warning' | 'secondary' }
> = {
  clean: { badge: 'no changes', variant: 'success' },
  changes: { badge: 'would change', variant: 'info' },
  incomplete: { badge: 'incomplete', variant: 'warning' },
  'no-agents': { badge: 'nothing to compare', variant: 'secondary' },
}

// The sentence under the headline, for the three verdicts that need one. A plan
// with changes does not: the list below it is the answer.
const VERDICT_NOTE: Record<PlanVerdict, string | null> = {
  clean: 'every agent is already converged to this ref.',
  changes: null,
  incomplete:
    'some agents could not be planned, so this is not a clean result: the ref may still change them.',
  'no-agents':
    'no agent has reported in, so there was nothing to compare this ref against. this is not a clean plan.',
}

export function PlanResult({ report }: { report: PlanReport }) {
  const verdict = planVerdict(report)
  const { badge, variant } = VERDICTS[verdict]

  // A plan of a whole fleet is a few hundred agents and most of them have
  // nothing to say, so a bordered block each buried the answer under a page of
  // tiny mono with no way to skip it. The agents with something to report are
  // kept; the rest collapse to a count, and what is left scrolls in a region of
  // its own rather than growing the page without bound.
  const reporting = report.agents.filter((agent) => agent.error || agent.changes.length > 0)
  const quiet = report.agents.length - reporting.length

  const note = VERDICT_NOTE[verdict]

  return (
    <div className="space-y-3">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <VerdictIcon verdict={verdict} />
        {/* The word, not only the icon and its colour (§2). A Badge variant
            rather than a colour className: the variants resolve through the
            --success / --warning / --info tokens, which is what a raw
            `text-emerald-600` here could never do in the dark theme. */}
        <Badge variant={variant}>{badge}</Badge>
        <span className="font-medium">{planHeadline(report)}</span>
        {/* min-w-0 and break-words: a ref is somebody else's branch name and
            this line is inside a card inside a column, so it has to be able to
            wrap. break-words rather than the break-all this carried - a ref is
            a structured identifier and breaks at its own `/` and `-` (§4),
            where break-all rendered `…-On-Edge-T` / `ier-EU-Central-1` with the
            hyphen one character away. The sha beside it is short here, so the
            opaque-token case does not arise. `code` is exempt from index.css'
            lowercasing, which is what keeps `feature/Fix-Traefik` readable as
            the branch that exists rather than one that does not. */}
        <code
          className="min-w-0 break-words text-ui text-muted-foreground"
          title={report.sha || undefined}
        >
          {report.ref}
          {report.sha ? ` (${shortSha(report.sha)})` : ''}
        </code>
      </p>

      {note && <p className="text-ui text-muted-foreground">{note}</p>}

      {reporting.length > 0 && (
        // The pane is drawn, not just clipped. With no border and no inset, the
        // `max-h-96` cut the last visible line in half against nothing at all:
        // the render showed one agent of four and a severed `…nd-standby-unit-`
        // with no edge to read it against, which looks like a broken card
        // rather than like a list that scrolls. A bordered, padded pane is the
        // console's existing shape for a scrollable region of data (see
        // features/values/views/Detail.tsx and the job output panes), and it is
        // what makes the clip legible as "there is more below".
        //
        // Rejected: dropping the height cap. `reporting` is every agent with
        // something to say, which on a fleet mid-rollout is all of them, and
        // the panel would then push the rest of the page off screen.
        <div
          tabIndex={0}
          role="region"
          aria-label="planned changes by agent"
          className="focus-ring max-h-96 space-y-3 overflow-y-auto rounded-lg border border-border/60 bg-muted/20 p-2"
        >
          {reporting.map((agent) => (
            <AgentChanges key={agent.agent_id} agent={agent} />
          ))}
        </div>
      )}

      {/* Only when something else was reported: 'clean' and 'no-agents' have
          already said the same thing about every agent in the report, and
          "0 agents have nothing to change" is not a sentence. */}
      {reporting.length > 0 && quiet > 0 && (
        <p className="text-ui text-muted-foreground">
          {quiet} {quiet === 1 ? 'agent has' : 'agents have'} nothing to change on this ref.
        </p>
      )}
    </div>
  )
}

function VerdictIcon({ verdict }: { verdict: PlanVerdict }) {
  const className = 'size-4 shrink-0'
  switch (verdict) {
    case 'clean':
      // Tokens, not raw palette: text-emerald-600 has no dark variant, so
      // this tick was near-invisible on the dark surface it usually sits on.
      return <CheckCircle2 aria-hidden className={cn(className, 'text-success')} />
    case 'incomplete':
      return <AlertTriangle aria-hidden className={cn(className, 'text-warning')} />
    case 'no-agents':
      return <HelpCircle aria-hidden className={cn(className, 'text-muted-foreground')} />
    default:
      return <GitCompareArrows aria-hidden className={cn(className, 'text-muted-foreground')} />
  }
}

// The colour each verb is marked with. A verb this build does not know gets the
// muted treatment rather than the "changed" one: mapping it to a colour that
// means something would be the console inventing a reading of a resource it
// cannot describe. planMarker draws it as '?' for the same reason, and the
// sr-only text names it verbatim, so nothing about it depends on the colour.
const ACTION_COLOUR: Record<string, string> = {
  added: 'text-success',
  removed: 'text-destructive',
  changed: 'text-warning',
}

function AgentChanges({ agent }: { agent: PlanAgent }) {
  return (
    <div className="min-w-0 rounded-lg border border-border/60 bg-card p-3">
      <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        {/* An agent id is a hostname somebody else chose: it wraps inside the
            card instead of widening it, and there is no lowercasing selector
            above it, so `web-01.EU` stays the host it is.
            break-words rather than break-all, which split a dotted hostname
            mid-label in the render - `…prod.intern` / `al.kontrolplane.example`
            - when the `.` beside it was a real break opportunity (§4). */}
        <span className="min-w-0 break-words font-mono text-ui font-medium">{agent.agent_id}</span>
        <span className="text-ui text-muted-foreground">{changeSummary(agent)}</span>
      </p>

      {/* An agent whose state would not render is a finding, not an
          omission: this ref would fail to converge on this host. */}
      {agent.error ? (
        <p className="mt-2 whitespace-pre-wrap break-words font-mono text-2xs leading-relaxed text-destructive/90">
          {agent.error}
        </p>
      ) : (
        <ul className="mt-2 space-y-0.5">
          {/* A resource id is the longest identifier in the product - a kind, a
              dot, and a path - and it is a structured one, so break-words breaks
              it after its own `/` and `-` and only forces a split when a segment
              alone will not fit. break-all, which this carried, broke at
              whatever character happened to land at the edge: the render showed
              `…/rendered/o` / `bservability/…` and `…textfile-col` /
              `lector-scrape-targets-01.yml`, which is a path an operator cannot
              read and cannot search their repo for. No `min-w-*` floor is needed
              with it: these are list items in a block, not cells whose width
              auto table layout decides. */}
          {orderedChanges(agent).map((change) => (
            <li key={change.id} className="break-words font-mono text-2xs text-muted-foreground">
              <span aria-hidden className={ACTION_COLOUR[change.action] ?? 'text-muted-foreground'}>
                {planMarker(change.action)}
              </span>{' '}
              {change.id}
              {/* Spoken rather than left to the colour and the glyph. */}
              <span className="sr-only"> {change.action}</span>
            </li>
          ))}
          {agent.unchanged > 0 && (
            <li className="pt-1 text-2xs text-muted-foreground/60">{agent.unchanged} unchanged</li>
          )}
        </ul>
      )}
    </div>
  )
}
