import {
  AlertTriangle,
  CircleCheck,
  CircleDot,
  CircleHelp,
  CircleMinus,
  CircleSlash,
  CircleX,
  GitCommitHorizontal,
  Layers,
  type LucideIcon,
  Pencil,
  Puzzle,
} from 'lucide-react'
import type { ComponentProps } from 'react'
import { Badge } from '@/components/ui/badge'
import { Card } from '@/components/ui/card'
import { DateTooltip } from '@/components/DateTooltip'
import { HintTooltip } from '@/components/HintTooltip'
import { labelClass, subtextClass } from '@/components/typography'
import { cn } from '@/lib/utils'
import type {
  DesiredState,
  OrphanedResource,
  ResourceOutcome,
  ResourceSource,
} from '@/lib/api/types'
import type { UnknownStateKind } from '@/features/agents/state'

// The panels the agent state tab is built from, beside the resource list itself.
//
// Extracted from views/$agentId/state/View.tsx, which was five hundred lines of
// which four were the five-state branch: the branch that decides whether an
// operator is looking at "nothing is declared here", "this machine has never
// converged" or "we could not ask" was buried under the chrome of the answer.
// The panels come out, the branch stays in the view, and each of these is now
// readable as one reading of the data.

type BadgeVariant = ComponentProps<typeof Badge>['variant']

interface OutcomeReading {
  label: string
  variant: BadgeVariant
  Icon: LucideIcon
  // Whether the label is somebody else's word rather than ours. index.css
  // lowercases every [data-slot='badge'] as chrome, which is right for the four
  // below and wrong for a verdict the agent named.
  verbatim?: boolean
}

// How each converge outcome is labelled and badged.
//
// "managed" is the wire value "unchanged": the resource was already in its
// desired state, the healthy steady state, so it takes the success variant.
// "applied" is a change made this run, so it reads as activity rather than
// health. Going through the Badge variants keeps the tints tracking the theme.
//
// "not run" is the wire value "skipped", and the rename is a correctness fix
// rather than a wording preference. pkg/types/resource.go reserves `skipped` for
// a resource blocked by a *failed requisite*, and is explicit that a satisfied
// guard (creates/unless/only_if) is an unchanged no-op and never a skip - the
// agent reports one as `unchanged (only_if)`. So the reading "skipped" invites
// is the one thing the word must not mean here: not "we looked and decided not
// to", but "a prerequisite failed, this never ran, and what the host holds for
// it is whatever it held before". That is a warning, and it needs a word that
// does not sound like a decision.
const OUTCOME: Record<ResourceOutcome, OutcomeReading> = {
  unchanged: { label: 'managed', variant: 'success', Icon: CircleCheck },
  applied: { label: 'applied', variant: 'info', Icon: CircleDot },
  failed: { label: 'failed', variant: 'error', Icon: CircleX },
  skipped: { label: 'not run', variant: 'warning', Icon: CircleSlash },
}

// The reading for one outcome, including one this console has never heard of.
//
// `ResourceOutcome` is hand-narrowed in lib/api/types.ts over a Go
// `map[string]string`, so it is a promise about the controlplane this bundle was
// built against and not about the one it is talking to. Indexing OUTCOME and
// destructuring the result threw a TypeError on any fifth value, and inside the
// router's error boundary that is not a broken badge: it is a blank state tab.
// The page that says what a machine holds rendering nothing at all, on the
// strength of one word it did not recognise.
//
// The rejected alternative was a fallback to `unchanged`, which is the shortest
// edit and the worst outcome on the page - a resource reported "managed", in
// green, because its real verdict could not be read. An unknown outcome shows
// the agent's own word in a neutral outline instead, which is the same answer
// StateReport.tsx's classify() has always given an unknown verdict, so the two
// views of one converge still agree.
function outcomeReading(outcome: string): OutcomeReading {
  return (
    OUTCOME[outcome as ResourceOutcome] ?? {
      label: outcome,
      variant: 'outline',
      Icon: CircleHelp,
      verbatim: true,
    }
  )
}

// The order the converge summary counts are read in: most urgent first, so the
// one number an operator is looking for is the one nearest the left.
const SUMMARY_ORDER: ResourceOutcome[] = ['failed', 'skipped', 'applied', 'unchanged']

// A badge for a resource's converge outcome. With a count it reads "3 managed"
// for the header summary; without, just the label.
export function OutcomeBadge({ outcome, count }: { outcome?: string; count?: number }) {
  if (!outcome) return null
  const { label, variant, Icon, verbatim } = outcomeReading(outcome)
  return (
    <Badge
      variant={variant}
      // An unrecognised verdict is the agent's own word and nothing bounds its
      // length, so this badge is sometimes our copy and sometimes data - and
      // under `pill` the data case took the width it asked for:
      // `partially_applied_pending_reboot_window` rendered as a ~380px pill in
      // the row's second `auto` track and squeezed the resource name's
      // `minmax(0,1fr)` column to a third of the row, the descriptive column
      // paying for a word the console could not read. At 560 it was worse - the
      // same badge was sliced at both ends, `tially_applied_pending_reboot_win`.
      // shape="block" (§3.2) caps and wraps it, at the same 14rem the source
      // pill beside it uses, and with the same wrap-anywhere for the same
      // reason - a verdict is one snake_case token, `break-words` will not
      // split it, and a `w-fit` badge sizes itself to that unsplittable word
      // and overflows its own cap. The four labels we write stay pills: they
      // are one short word and must never wrap.
      shape={verbatim ? 'block' : 'pill'}
      data-verbatim={verbatim || undefined}
      className={cn(
        verbatim && 'max-w-56 min-w-0 shrink wrap-anywhere [&>svg]:shrink-0',
        count !== undefined && 'tabular-nums',
      )}
    >
      <Icon aria-hidden />
      {count !== undefined ? `${count} ${label}` : label}
    </Badge>
  )
}

// A pill naming the layer a resource was inherited from: a matching profile, a
// module a profile includes (with the profile in the tooltip), or the per-agent
// manual apply. The icon carries the layer type so it scans at a glance.
//
// Bounded and wrapping, because this sits in an `auto` grid track next to a
// resource name in a `minmax(0,1fr)` one: an `auto` track is sized by its
// content, so a long profile name took the width it wanted and the enclosing
// card's `overflow-hidden` cut the pill.
//
// `max-w-40 truncate` was the previous answer to that, and the render says it
// was the wrong one. `truncate`'s ellipsis needs a block container, and a `pill`
// badge is `inline-flex justify-center overflow-hidden` - so the name was
// centred inside the cap and sliced at *both* ends with no ellipsis at either:
// `edge-ingress-hardening-eu-central-1-production` rendered as
// `-hardening-eu-central`, and the module `base-hardening-sshd-and-pam` as
// `e-hardening-sshd-and-`. Neither is a name an operator can grep their repo
// for, and neither is visibly a fragment, which is the §4 failure - clipping
// data with no recourse - in its worst form: it reads as a different name.
//
// shape="block" (§3.2) caps the pill and wraps inside the cap instead, so every
// character of the layer's name is on the row. `min-w-0 shrink` lets the track
// give way when the descriptive column needs the space: without them the badge's
// base `shrink-0` held this column at its full cap in the narrow render and the
// resource name paid for it. `[&>svg]:shrink-0` keeps the layer icon square once
// the badge is allowed to shrink.
//
// max-w-56 rather than the max-w-40 the truncating version used, because a
// wrapping pill has to be judged on the render rather than on the cap: at 10rem
// a 45-character profile name wrapped to *four* lines and made a one-line
// resource row 100px tall, a provenance column taller than the resource it
// describes. 14rem holds a name that long in two, and still leaves two thirds of
// the desktop row to the resource name.
//
// wrap-anywhere, not the shape's own break-words, and this one is only knowable
// from a render: a badge is `w-fit`, and fit-content resolves to the *min-content*
// width, which `overflow-wrap: break-word` deliberately does not reduce. So a
// layer name with no hyphen or dot in it sized the pill past its own max-width
// and the text ran straight out of the badge - the cap held, the word did not
// (proved at 2x with `partially_applied_pending_reboot_window`, which is the
// same shape of token). `anywhere` reduces min-content, so the cap decides the
// width and the word breaks inside it; it still prefers the hyphens a name like
// `edge-ingress-hardening-eu-central-1-production` offers, which is what
// break-all would have thrown away.
const PILL = 'max-w-56 min-w-0 shrink font-normal wrap-anywhere [&>svg]:shrink-0'

export function SourcePill({ source }: { source?: ResourceSource }) {
  if (!source) return null

  if (source.origin === 'module') {
    // HintTooltip rather than a focusable Badge: a `tabIndex` span has no role,
    // so the tab stop announced the module name and nothing about why it is a
    // tab stop, and the hint was lost entirely with tooltips switched off.
    //
    // It also carries data-verbatim on both the trigger and the panel, which is
    // what keeps a module called `Base-Hardening` from being served back to the
    // operator as `base-hardening`.
    return (
      <HintTooltip
        underline={false}
        hint={
          <>
            module, included by profile <span className="font-medium">{source.profile_name}</span>
          </>
        }
      >
        <Badge variant="outline" shape="block" className={PILL}>
          <Puzzle aria-hidden />
          {source.module_name}
        </Badge>
      </HintTooltip>
    )
  }

  if (source.origin === 'profile') {
    // data-verbatim: a bare badge, so unlike the module pill above nothing else
    // exempts it from the lowercasing index.css applies to every badge, and a
    // profile's name is the operator's word rather than ours.
    return (
      <Badge variant="outline" shape="block" data-verbatim className={PILL}>
        <Layers aria-hidden />
        {source.profile_name}
      </Badge>
    )
  }

  if (source.origin === 'manual') {
    return (
      <Badge variant="outline" shape="block" className={PILL}>
        <Pencil aria-hidden />
        manual
      </Badge>
    )
  }

  // Not folded into the branch above as an `else`, which is what it was.
  // `ResourceSource.origin` is a bare Go string, so a newer controlplane can
  // attribute a resource to a layer this console has no icon for - and the
  // fallthrough claimed every one of them was a *manual apply*, the single
  // origin that means "no config repo is responsible for this resource". An
  // operator chasing where a resource came from was being sent to look for a
  // hand-typed apply that never happened. The origin's own word instead.
  return (
    <Badge variant="outline" shape="block" data-verbatim className={PILL}>
      <CircleHelp aria-hidden />
      {source.origin}
    </Badge>
  )
}

// Which commit this host is actually at.
//
// Two shas, both from the same response: the one the host's last successful
// converge was rendered from, and the one the organisation has synced now. A
// host that has never reported one says so rather than reading as either synced
// or behind - the same rule the patch page follows for a host that has not
// reported a posture.
function SyncedAt({ state }: { state: DesiredState }) {
  const converged = state.converged_sha
  const source = state.source_sha

  if (!converged) {
    return <span className={subtextClass}>no commit reported</span>
  }

  const behind = Boolean(source) && source !== converged

  return (
    <span className={cn(subtextClass, 'inline-flex items-center gap-1.5')}>
      <GitCommitHorizontal aria-hidden className="size-3.5 shrink-0" />
      converged at <code className="text-ui text-foreground">{converged.slice(0, 7)}</code>
      {/* Through the console's own tooltip, like SourcePill above: the native
          `title` this replaces was mouse-only, unreachable by keyboard, and the
          one hint on the tab that ignored the disable-tooltips preference. */}
      {behind && (
        <HintTooltip underline={false} hint={`the source is at ${source}`}>
          <Badge variant="warning">behind {source?.slice(0, 7)}</Badge>
        </HintTooltip>
      )}
    </span>
  )
}

// The layers a desired state was composed from, derived from the per-resource
// provenance: each matching profile, the modules it includes, and whether a
// manual apply contributed.
//
// The origin switch is exhaustive for the same reason SourcePill's is. It used
// to be "manual, or else a profile", so a resource attributed to a layer this
// console has never heard of was filed under a profile named by the `??
// 'profile'` fallback below - the overview of what composed this machine's state
// listing a profile that does not exist, in a fleet where profile names are what
// an operator greps their repo for. An unrecognised origin gets a pill of its
// own, carrying the word the controlplane sent.
function InheritedFrom({ sources }: { sources: Record<string, ResourceSource> }) {
  const profiles: Record<string, Set<string>> = {}
  const others = new Set<string>()
  let hasManual = false
  for (const source of Object.values(sources)) {
    if (source.origin === 'manual') {
      hasManual = true
      continue
    }
    if (source.origin !== 'profile' && source.origin !== 'module') {
      others.add(source.origin)
      continue
    }
    // The fallback stays, and is now only reachable where it is honest: a
    // profile- or module-origin resource whose profile name the controlplane did
    // not send.
    const profile = source.profile_name ?? 'profile'
    profiles[profile] ??= new Set<string>()
    if (source.origin === 'module' && source.module_name) {
      profiles[profile].add(source.module_name)
    }
  }
  const entries = Object.entries(profiles)
  if (entries.length === 0 && others.size === 0 && !hasManual) return null

  return (
    <div className="space-y-2 px-4 py-3">
      <h3 className={labelClass}>inherited from</h3>
      {/* break-words, not the break-all these three names carried (§4). A
          profile, module or origin name is a structured identifier - a
          hyphenated or dotted word - so break-words keeps its min-content at the
          longest segment and only splits one that genuinely cannot fit, while
          break-all offered to split `edge-ingress-hardening-eu-central-1-production`
          one character before the card edge. Nothing in the render needed either;
          the point is which one it does when a name finally is too long. */}
      <ul className="flex flex-wrap items-center gap-2">
        {entries.map(([name, modules]) => (
          <li
            key={name}
            className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5"
          >
            <Layers aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="break-words text-sm font-medium">{name}</span>
            {modules.size > 0 && (
              <>
                <span className={subtextClass}>includes</span>
                {[...modules].map((module) => (
                  <span
                    key={module}
                    className="flex min-w-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-ui"
                  >
                    <Puzzle aria-hidden className="size-3 shrink-0" />
                    <span className="break-words">{module}</span>
                  </span>
                ))}
              </>
            )}
          </li>
        ))}
        {hasManual && (
          <li className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5">
            <Pencil aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="text-sm font-medium">manual apply</span>
          </li>
        )}
        {[...others].map((origin) => (
          <li
            key={origin}
            className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5"
          >
            <CircleHelp aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="break-words text-sm font-medium">{origin}</span>
            <span className={subtextClass}>layer this console cannot name</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

// The header card above the resource list: what the state was composed from,
// when it last converged, which commit that was, and the per-outcome counts.
//
// It is also where the third of the tab's three readings lives. "this machine
// has never converged" is not "nothing is declared for it" and not "we could not
// ask", and it is the one an operator is most likely to mistake for the others,
// because it renders a full desired state with an empty outcome column beside
// every row. Twenty blank cells are not an answer, so the card says the reason
// once, in words, instead of leaving the list to imply it.
export function StateSummary({ state }: { state: DesiredState }) {
  const outcomes = Object.values(state.outcomes ?? {})
  const summary = SUMMARY_ORDER.map((outcome) => ({
    outcome,
    count: outcomes.filter((v) => v === outcome).length,
  })).filter((entry) => entry.count > 0)

  // Counts this console could not read, rolled up rather than listed: a fifth
  // verdict from a newer agent is one badge saying so, not one badge per
  // unrecognised word, and it must not be quietly absent from a row of counts
  // that otherwise adds up to the resources in the run.
  const unreadable = outcomes.filter((v) => !(v in OUTCOME)).length
  const converged = Boolean(state.converged_at)

  return (
    <Card className="mb-6 gap-0 divide-y divide-border p-0">
      <InheritedFrom sources={state.sources ?? {}} />

      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        {converged ? (
          <span className={subtextClass}>
            last converged <DateTooltip date={state.converged_at} className="text-foreground" />
          </span>
        ) : (
          <span className={subtextClass}>not converged yet</span>
        )}
        <span className="text-muted-foreground/40">&middot;</span>
        <SyncedAt state={state} />
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {summary.map(({ outcome, count }) => (
            <OutcomeBadge key={outcome} outcome={outcome} count={count} />
          ))}
          {unreadable > 0 && (
            <Badge variant="outline" className="tabular-nums">
              <CircleHelp aria-hidden />
              {unreadable} not recognised
            </Badge>
          )}
        </div>
      </div>

      {!converged && (
        <p className={cn(subtextClass, 'px-4 py-3')}>
          this agent has not reported a converge, so none of the resources below has an outcome yet.
          it converges on its schedule, or immediately from converge now in the header.
        </p>
      )}
    </Card>
  )
}

// What the host still holds that nothing declares any more.
//
// The one thing a declarative tool could not previously say. Deleting a resource
// from the config repo stopped dispatching it and left it on the host, so the
// repository said what should exist and never what should not. Rendered as its
// own card rather than a row in the list above, because these resources are not
// part of the desired state - they are what is left over from an older one.
//
// It says nothing about deleting them, and that is deliberate: a resource kind
// has no universal inverse (a command cannot be un-run, stopping a service is a
// different intent from ceasing to manage it), so the decision stays with the
// operator and this only makes it visible.
export function StateOrphans({ orphans }: { orphans: OrphanedResource[] }) {
  if (orphans.length === 0) return null

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-4 py-3">
        <CircleMinus aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        {/* h3, not the h2 this was: it renders as a sibling of the resource
            sections, which are h3 under the tab's one h2. As an h2 it claimed to
            be a peer of "desired state" while sitting inside it, so the tab's
            outline disagreed with its own layout.
            labelClass, not the `text-sm font-medium` it carried: that string is
            one of the three label variants typography.ts was extracted to
            collapse, and it left this card's heading and the section headings
            directly above it - identical in role - set in two different faces at
            two different sizes. */}
        <h3 className={labelClass}>no longer declared</h3>
        <Badge variant="secondary" className="tabular-nums">
          {orphans.length}
        </Badge>
        {/* On its own line under the heading on a phone rather than hidden
            there, which is what `hidden sm:block` did: this sentence is the
            only place the card says what "no longer declared" means, and an
            operator checking a host from a handset needs it as much as one at
            a desk. basis-full drops it below; from sm it rejoins the row. */}
        <p className={cn(subtextClass, 'basis-full sm:ml-auto sm:basis-auto')}>
          still on this host; nothing in the config repo asks for them
        </p>
      </div>
      <ul className="divide-y divide-border">
        {orphans.map((orphan) => (
          <li key={orphan.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
            {/* data-verbatim: a kind is the agent's word, and index.css
                lowercases every badge. Today's kinds are already lowercase, so
                this changes no pixel - it stops the next one that is not from
                being quietly restyled into something that is not a kind. */}
            <Badge variant="secondary" data-verbatim className="font-mono font-normal">
              {orphan.kind}
            </Badge>
            {/* Wrapped, not truncated: an orphan id is "<kind>.<name>" and a
                name can be a templated path, so truncating hid the half that
                says which resource this is and offered no way to see it.
                break-words rather than the break-all it was, because a path is
                structured (§4): in the narrow render break-all split
                `.../middlewares/eu-central-1/rateli | mit-web-edge-07-...` mid
                segment, and break-words breaks it at the `/` and `-` the id
                already offers. */}
            <code className="min-w-0 break-words text-ui">{orphan.id}</code>
            {orphan.orphaned_at && (
              <span className={cn(subtextClass, 'ml-auto whitespace-nowrap')}>
                undeclared since <DateTooltip date={orphan.orphaned_at} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  )
}

// Resource kinds in the response that this console has no section for.
//
// Not a footnote. The sections above are everything this bundle knows how to lay
// out, and a kind missing from them is a resource this machine is being held to
// that the page does not show - so before this panel the tab answered "here is
// the desired state" with part of it, and an operator comparing the count
// against the agent's own report had nothing to explain the difference.
//
// What it does and does not claim is the whole design. It states the kind's name
// and the number of resources the document declared under it, both facts off the
// wire. It does not try to render them, does not guess what they do, and does
// not let the page call the machine converged on their behalf. And it sends the
// operator to the console's version rather than to their config repo: the repo
// is not what is behind here, which is the error-versus-empty distinction
// arriving one layer up.
export function StateUnrecognised({ kinds }: { kinds: UnknownStateKind[] }) {
  if (kinds.length === 0) return null

  return (
    <Card className="overflow-hidden p-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-4 py-3">
        <AlertTriangle aria-hidden className="size-4 shrink-0 text-warning" />
        {/* h3 and labelClass for the same reasons as StateOrphans above: a
            sibling of the resource sections, in the one label style the console
            has. */}
        <h3 className={labelClass}>kinds this console cannot read</h3>
        <Badge variant="warning" className="tabular-nums">
          {kinds.length}
        </Badge>
        {/* Shown at every width, for the reason StateOrphans gives. */}
        <p className={cn(subtextClass, 'basis-full sm:ml-auto sm:basis-auto')}>
          declared for this host by an agent newer than this console
        </p>
      </div>
      <ul className="divide-y divide-border">
        {kinds.map(({ kind, count }) => (
          <li key={kind} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
            {/* A `code` element, which index.css exempts from lowercasing: this
                is a field name off the wire, not a word of ours. break-words,
                like every other identifier on this tab (§4): a kind is a
                snake_case word and break-all would split it one character
                before the edge rather than at the underscore. */}
            <code className="min-w-0 break-words text-ui">{kind}</code>
            <span className={cn(subtextClass, 'ml-auto whitespace-nowrap tabular-nums')}>
              {/* "declared" with no number for a kind that did not arrive as an
                  array. The console can see the field is populated and cannot
                  see how many resources are in it, and saying so beats inventing
                  a count. */}
              {count === undefined ? 'declared' : `${count} declared`}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}
