import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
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
import type { FlowStage } from '@/components/Flow'

// What the three automation objects are, in the hub's own words.
//
// This is documentation copy, not layout: three paragraphs of editorial prose
// plus the generic chain each one belongs to. It sat inside views/Layout.tsx,
// where it was 80 of that file's 274 lines and made editing a sentence a matter
// of opening the component that renders it. The layout imports it; the route
// file stays declarative and does not see it at all.
//
// They are one section rather than three nav entries because all three are
// declared in the git source and reconciled on sync, and because each is only
// half an explanation without the other two: an event fires a reactor, the clock
// fires a schedule, and an orchestration is the ordered work either of them (or
// the cli) sets off.
export type Section = {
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

export const sections: Section[] = [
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
    // This paragraph sits directly above the schedules table, which is where the
    // two clocks on that page get named: the cron is matched on the
    // controlplane's, the "last run" timestamps are rendered on the reader's,
    // and neither of them says so anywhere else on the list.
    detail: (
      <>
        a schedule is the clock half of automation. on each match it either fans one function out to
        the agents its selector matches (with <code className="text-ui">converge</code>, that is a
        periodic state apply) or starts an orchestration run. the expression is standard 5-field
        cron, matched to the minute in the controlplane&apos;s own local time, which is the clock
        the <em>when</em> and <em>next run</em> columns below are read on, and not necessarily
        yours.
      </>
    ),
    docs: 'orchestrations',
  },
]
