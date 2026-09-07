import type { ReactNode } from 'react'
import { Link, Outlet, useLocation } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  CalendarClock,
  Clock,
  History,
  ListOrdered,
  Server,
  Terminal,
  Workflow,
  Zap,
} from 'lucide-react'
import { reactorsQuery } from '@/features/reactors/queries'
import { orchestrationsQuery } from '@/features/orchestrations/queries'
import { schedulesQuery } from '@/features/schedules/queries'
import { CountPill, PageHeader } from '@/components/PageHeader'
import { FlowPanel, type FlowStage } from '@/components/Flow'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { cva } from 'class-variance-authority'
import { cn } from '@/lib/utils'

// The runtime-behaviour section: reactors, orchestrations, and schedules. All
// three are declared in the git source and reconciled on sync, so they share
// one home rather than three separate nav entries.
//
// They are also the three objects nobody in the console triggers by hand, which
// is why this hub explains as much as it navigates: each section carries what it
// is, the chain it belongs to, and how it relates to the other two: an event
// fires a reactor, the clock fires a schedule, and an orchestration is the
// ordered work either of them (or the cli) sets off.
type Section = {
  label: 'reactors' | 'orchestrations' | 'schedules'
  to: '/automation' | '/automation/orchestrations' | '/automation/schedules'
  exact: boolean
  icon: typeof Zap
  // One line on the nav card: what this thing is, before it is clicked.
  blurb: string
  // The mechanism, generically: trigger, the object, effect.
  stages: FlowStage[]
  // The mechanics the chain cannot draw: wildcards, gating, the clock konfig
  // reads. Shown for the section being looked at.
  detail: ReactNode
  // Where the documentation spells the whole thing out.
  docs: string
}

// The nav card's surface, as a variant rather than a ternary inside cn(): the
// active and resting states are one design with one axis, and written as a
// ternary the two strings drifted (different border colours, different hover)
// without anything naming them as the same thing. The surface itself comes from
// ui/card.tsx rather than being re-typed here.
const navCard = cva('w-full min-w-0 gap-1 transition-colors', {
  variants: {
    active: {
      true: 'bg-muted/50 ring-foreground/25',
      false: 'hover:bg-muted/30 hover:ring-foreground/20',
    },
  },
  defaultVariants: { active: false },
})

const sections: Section[] = [
  {
    label: 'reactors',
    to: '/automation',
    exact: true,
    icon: Zap,
    blurb: 'when an event matches, act on the agent that emitted it',
    stages: [
      { label: 'fleet event', hint: 'category.event', icon: Activity },
      { label: 'reactor', hint: 'pattern match', icon: Zap, subject: true },
      { label: 'converge · run · webhook', icon: Server },
    ],
    detail: (
      <>
        a reactor is a standing rule on the controlplane: it watches the{' '}
        <Link to="/events" className="underline underline-offset-4 hover:text-foreground">
          event stream
        </Link>{' '}
        and, on a match, converges the agent that emitted the event, runs a function against it, or
        posts the event json to a webhook. an empty <code className="text-ui">category</code> or{' '}
        <code className="text-ui">event</code> is a wildcard, so one rule can watch a whole
        category. converge and run are debounced per reactor and agent, which is what stops a rule
        that reacts to its own result from looping.
      </>
    ),
    docs: 'events',
  },
  {
    label: 'orchestrations',
    to: '/automation/orchestrations',
    exact: false,
    icon: Workflow,
    blurb: 'ordered, multi-agent work: one step at a time across the fleet',
    stages: [
      { label: 'cli or schedule', icon: Terminal },
      { label: 'orchestration', icon: Workflow, subject: true },
      { label: 'step → step → step', hint: 'each a fan-out', icon: ListOrdered },
      { label: 'run', hint: 'recorded', icon: History },
    ],
    detail: (
      <>
        an orchestration is what a single fan-out cannot express: migrate the database,{' '}
        <em>then</em> rolling-restart the web tier. each step targets its own slice of the fleet
        with a selector and runs one function there; the next step waits for it to return.{' '}
        <code className="text-ui">require</code> gates a step behind earlier ones, a failed step
        stops the run unless it is marked continue-on-failure, and every trigger (the cli or a
        schedule) leaves a{' '}
        <Link
          to="/orchestration-runs"
          className="underline underline-offset-4 hover:text-foreground"
        >
          run
        </Link>{' '}
        behind.
      </>
    ),
    docs: 'orchestrations',
  },
  {
    label: 'schedules',
    to: '/automation/schedules',
    exact: false,
    icon: CalendarClock,
    blurb: 'on a cron: fan a function out, or start an orchestration',
    stages: [
      { label: 'cron', hint: '*/15 * * * *', icon: Clock },
      { label: 'schedule', icon: CalendarClock, subject: true },
      { label: 'function fan-out or orchestration run', icon: Workflow },
    ],
    detail: (
      <>
        a schedule is the clock half of automation. on each match it either fans one function out to
        the agents its selector matches (with <code className="text-ui">converge</code>, that is a
        periodic state apply) or starts an orchestration run. the expression is standard 5-field
        cron, matched to the minute in the controlplane&apos;s own local time.
      </>
    ),
    docs: 'orchestrations',
  },
]

// A per-section count mirrors the agent detail nav, giving each one's volume at
// a glance without opening it. Keyed to the labels so a renamed section cannot
// silently fall back to a count of zero.
//
// Which section is open decides which mechanism is explained below the nav.
// Reactors are the index route, so they are the fallback rather than a match.
export function Layout() {
  const { pathname } = useLocation()
  const { data: reactors } = useQuery(reactorsQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())
  const { data: schedules } = useQuery(schedulesQuery())

  // Undefined rather than 0 while a query is in flight or has failed: "reactors
  // 0" on the nav card reads as "you have no reactors", and then the page it
  // leads to correctly says the fetch failed. A dash says "we could not ask".
  const counts: Record<Section['label'], number | undefined> = {
    reactors: reactors?.length,
    orchestrations: orchestrations?.length,
    schedules: schedules?.length,
  }

  const active =
    sections.find((s) => !s.exact && pathname.startsWith(s.to)) ??
    sections.find((s) => s.exact) ??
    sections[0]

  return (
    <div>
      {/* This hub owns the heading for all three sections; the list pages under
          it render only their table, so there is one h1 for the section. */}
      <PageHeader
        title="automation"
        description={
          <>
            the three ways work happens with nobody at a terminal: an event fires a{' '}
            <strong className="font-medium text-foreground">reactor</strong>, the clock fires a{' '}
            <strong className="font-medium text-foreground">schedule</strong>, and an{' '}
            <strong className="font-medium text-foreground">orchestration</strong> is the ordered,
            multi-step work a schedule or the cli sets off. all three are declared in your git
            source&apos;s <code className="text-ui">konfig.hcl</code> and reconciled on sync.
          </>
        }
        action={
          <Button size="sm" variant="outline" asChild>
            <Link to="/orchestration-runs">
              <History aria-hidden />
              runs
            </Link>
          </Button>
        }
      />

      {/* The nav is three cards rather than three words: an operator who has not
          met these objects can tell them apart before clicking one. */}
      <nav aria-label="automation sections" className="mb-4">
        <ul className="grid gap-2 sm:grid-cols-3">
          {sections.map((section) => {
            const current = section.label === active.label
            const count = counts[section.label]
            return (
              <li key={section.label} className="flex">
                <Link
                  to={section.to}
                  // Active state is derived from the pathname above rather than
                  // from activeProps, because the same answer also decides which
                  // mechanism is explained below the nav: one source, not two.
                  //
                  // Both halves here are load-bearing. Link sets its own
                  // aria-current="page" whenever its target is active, and
                  // matching is prefix-based by default - so /automation counts
                  // as active on every route beneath it, and on
                  // /automation/orchestrations two cards announced themselves as
                  // the current page. `exact` makes Link's own answer agree with
                  // ours, and the explicit "false" (a real aria-current token,
                  // not undefined) overrides it rather than leaving it to a
                  // default. The visual highlight was always right; only the
                  // screen-reader announcement was wrong, which is exactly the
                  // kind of bug that survives a visual review.
                  activeOptions={{ exact: true }}
                  aria-current={current ? 'page' : 'false'}
                  className="focus-ring flex w-full min-w-0 rounded-xl"
                >
                  <Card size="sm" className={navCard({ active: current })}>
                    <span className="flex min-w-0 flex-col gap-1 px-(--card-spacing)">
                      <span className="flex items-center gap-2">
                        <section.icon
                          aria-hidden
                          className={cn(
                            'size-4 shrink-0',
                            current ? 'text-foreground' : 'text-muted-foreground',
                          )}
                        />
                        <span className="min-w-0 truncate text-sm font-medium">
                          {section.label}
                        </span>
                        {/* The same pill the page header uses: the nav rendered
                            its own with different padding and no vertical
                            padding, so one pill was two sizes on one screen. */}
                        <span className="ml-auto">
                          {count === undefined ? (
                            <span className="text-ui tabular-nums text-muted-foreground">
                              &mdash;
                            </span>
                          ) : (
                            <CountPill count={count} />
                          )}
                        </span>
                      </span>
                      <span className="text-ui leading-relaxed text-muted-foreground">
                        {section.blurb}
                      </span>
                    </span>
                  </Card>
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>

      {/* The open section's mechanism, in the same shape its detail pages use. */}
      <FlowPanel stages={active.stages} docs={active.docs} className="mb-6">
        {active.detail}
      </FlowPanel>

      <Outlet />
    </div>
  )
}
