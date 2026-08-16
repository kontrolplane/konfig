import type { ReactNode } from 'react'
import { Link, Outlet, useLocation } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  BookOpen,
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
import { PageHeader } from '@/components/PageHeader'
import { Flow, type FlowStage } from '@/components/Flow'
import { Button } from '@/components/ui/button'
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
        posts the event json to a webhook. an empty <code className="text-xs">category</code> or{' '}
        <code className="text-xs">event</code> is a wildcard, so one rule can watch a whole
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
        <code className="text-xs">require</code> gates a step behind earlier ones, a failed step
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
        the agents its selector matches (with <code className="text-xs">converge</code>, that is a
        periodic state apply) or starts an orchestration run. the expression is standard 5-field
        cron, matched to the minute in the controlplane&apos;s own local time.
      </>
    ),
    docs: 'orchestrations',
  },
]

export function Layout() {
  const { pathname } = useLocation()
  const { data: reactors } = useQuery(reactorsQuery())
  const { data: orchestrations } = useQuery(orchestrationsQuery())
  const { data: schedules } = useQuery(schedulesQuery())

  // A per-section count mirrors the agent detail nav, giving each one's volume
  // at a glance without opening it. Keyed to the labels so a renamed section
  // cannot silently fall back to a count of zero.
  const counts: Record<Section['label'], number> = {
    reactors: reactors?.length ?? 0,
    orchestrations: orchestrations?.length ?? 0,
    schedules: schedules?.length ?? 0,
  }

  // Which section is open decides which mechanism is explained below the nav.
  // Reactors are the index route, so they are the fallback rather than a match.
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
            source&apos;s <code className="text-xs">konfig.hcl</code> and reconciled on sync.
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
            return (
              <li key={section.label} className="flex">
                <Link
                  to={section.to}
                  // Active state is derived from the pathname above rather than
                  // from activeProps, because the same answer also decides which
                  // mechanism is explained below the nav: one source, not two.
                  aria-current={current ? 'page' : undefined}
                  className={cn(
                    'flex w-full min-w-0 flex-col gap-1 rounded-xl border p-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
                    current
                      ? 'border-foreground/25 bg-muted/50'
                      : 'border-border bg-card hover:border-foreground/15 hover:bg-muted/30',
                  )}
                >
                  <span className="flex items-center gap-2">
                    <section.icon
                      aria-hidden
                      className={cn(
                        'size-4 shrink-0',
                        current ? 'text-foreground' : 'text-muted-foreground',
                      )}
                    />
                    <span className="min-w-0 truncate text-sm font-medium">{section.label}</span>
                    <span className="ml-auto rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground">
                      {counts[section.label]}
                    </span>
                  </span>
                  <span className="text-xs leading-relaxed text-muted-foreground">
                    {section.blurb}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>

      {/* The open section's mechanism, in the same shape its detail pages use. */}
      <div className="mb-6 rounded-xl border border-dashed border-border bg-muted/20 p-4">
        <Flow stages={active.stages} />
        <p className="mt-3 max-w-3xl text-[13px] leading-relaxed text-muted-foreground">
          {active.detail}{' '}
          <Link
            to="/documentation"
            hash={active.docs}
            className="inline-flex items-center gap-1 whitespace-nowrap underline underline-offset-4 hover:text-foreground"
          >
            <BookOpen aria-hidden className="size-3.5" />
            documentation
          </Link>
        </p>
      </div>

      <Outlet />
    </div>
  )
}
