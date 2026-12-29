import { memo } from 'react'
import type { AgentStatus, OrchestrationRunStatus, StepStatus, TaskStatus } from '@/lib/api/types'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { knownOutcomeVariant } from '@/components/status-variant'

// The status-to-variant mapping lives in ./status-variant, which is the whole
// point of that file: a module exporting both a component and a plain function
// loses fast refresh for every component in it, so the badge's markup could not
// be edited without a full page reload.
//
// `outcomeVariant` was re-exported from here for a while so existing call sites
// kept resolving, but the re-export did not buy the boundary back - this repo's
// eslint allows a re-exported *constant*, not a function - so it was the one
// thing still costing the refresh. Every feature now imports the sibling
// directly and the value re-export is gone. The type re-exports stay: types are
// erased, so they cost nothing.
export type { OutcomeStatus, StatusVariant } from '@/components/status-variant'

// The status word is the label, so hue only reinforces it: an operator who
// cannot separate the amber pill from the green one still reads the fleet.
//
// The status arrives typed, so knownOutcomeVariant is a total lookup and no
// status can fall through to the solid default pill that means nothing. The
// three badges below share that one lookup instead of holding a map each: the
// unions overlap on four words, and three maps is how one of them ends up
// answering `destructive` where the others answer `error`.
//
// All four components here are memoised. They are leaves in the hottest rows
// the console has - every agent, task, run and step - their props are one or
// two strings, and those lists re-render wholesale on each 5-10s poll. A skipped
// badge saves the cva + tailwind-merge class resolution; a skipped StatusDot
// saves a whole Radix tooltip root.
export const StatusBadge = memo(function StatusBadge({
  status,
}: {
  status: AgentStatus | TaskStatus
}) {
  return <Badge variant={knownOutcomeVariant(status)}>{status}</Badge>
})

export const RunStatusBadge = memo(function RunStatusBadge({
  status,
}: {
  status: OrchestrationRunStatus
}) {
  return <Badge variant={knownOutcomeVariant(status)}>{status}</Badge>
})

export const StepStatusBadge = memo(function StepStatusBadge({ status }: { status: StepStatus }) {
  return <Badge variant={knownOutcomeVariant(status)}>{status}</Badge>
})

// The leading status light: a small dot with a soft ring, read at a glance in
// place of a text badge, which is what an agent list wants when the name is the
// thing being scanned and liveness is the qualifier on it.
//
// It carries the same --success / --warning tokens the badge does rather than a
// hand-written `bg-green-500`, so the two cannot drift and the dark variant is
// the token's problem rather than each call site's.
//
// Those tokens are tuned as *foreground* colours, which is a stricter
// requirement than a 10px dot needs: measured against --background they are
// 5.16:1 / 5.15:1 in light and 8.67:1 / 10.19:1 in dark, so as a solid fill the
// dot clears the 3:1 floor for non-text UI several times over in both themes. It
// reads deeper and less acid than the green-500/amber-500 it replaced, which is
// what a 2.5px dot on a white card wants.
//
// What it does *not* survive is the absence of colour. Light's success and
// warning are level by construction - the three outcome tokens were set to one
// lightness so a row of badges reads as a family rather than a traffic light -
// and level lightness means 1.00:1 against each other, 1.17:1 in dark. Two dots
// that differ in hue and in nothing else are one dot on a monochrome display and
// to an achromatopsic reader. So the word below is not a courtesy: for this
// component it is the whole signal, and a surface that shows the dot without it
// is reporting liveness in a channel some of its operators do not have.
//
// Offline is deliberately the muted foreground and not a hue: desired state is
// persisted and re-issued on reconnect, so an offline agent wants no attention.
const dot: Record<AgentStatus, string> = {
  online: 'bg-success ring-success/20',
  offline: 'bg-muted-foreground/40 ring-muted-foreground/10',
  unreachable: 'bg-warning ring-warning/20',
}

// A hollow ring for a status the console has never heard of, for the same reason
// the badge's unknown case is an untinted `outline` pill: an unrecognised status
// must not borrow the pill or the dot of a deliberate all-clear.
//
// Unreachable through the type, and kept anyway because the failure without it
// is silent: `dot[status]` on a status added to pkg/types but not to the map
// above is undefined, and the dot then renders with no fill at all - an
// invisible light next to a hostname, which an operator scanning 200 rows reads
// as "nothing to see here". The ring width is overridden rather than added to;
// `cn` is tailwind-merge, so the later class wins.
const unknownDot = 'bg-transparent ring-2 ring-muted-foreground'

// Colour alone does not survive a monochrome display or a colour-blind
// operator, and dropping the badge drops the word that carried the meaning - so
// the status is stated for assistive technology and on hover, and the dot
// itself stays out of the accessibility tree rather than being read as an
// unlabelled graphic.
//
// The hover copy goes through the console's own Tooltip rather than a native
// `title`: `title` is unreachable by keyboard, arrives after a browser-owned
// delay, cannot be styled, and - the reason it matters here - bypasses the
// disable-tooltips preference that ui/tooltip.tsx implements for every other
// hint in the app. The sr-only text stays regardless, so the status is still
// announced when tooltips are switched off.
//
// The trigger is a span and not a button on purpose: every call site renders
// this inside a row-wide anchor, and a focusable trigger there would be both
// invalid markup and the second tab stop per row that RowLink exists to avoid.
// The consequence is that the *visible* word is pointer-only - a sighted
// keyboard user gets the dot and nothing else. That is a call-site decision, not
// one this component can make: a surface where hue is the only thing a sighted
// operator gets should render the word beside the dot.
export const StatusDot = memo(function StatusDot({
  status,
  className,
}: {
  status: AgentStatus
  className?: string
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn('inline-flex shrink-0 items-center', className)}>
          <span
            aria-hidden
            className={cn('size-2.5 rounded-full ring-4', dot[status] ?? unknownDot)}
          />
          <span className="sr-only">{status}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent>{status}</TooltipContent>
    </Tooltip>
  )
})
