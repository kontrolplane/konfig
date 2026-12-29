import { memo } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  History,
  Layers,
  RefreshCw,
  Server,
  ShieldAlert,
  Workflow,
  Zap,
} from 'lucide-react'
import { FlowChainPanel, type FlowChain } from '@/components/Flow'

// What happens *to* the fleet, drawn from whichever of its five pages you are
// looking at.
//
// The sidebar's fleet group is the things that happened, as against the
// configuration group's things that are declared - and every one of them is a
// step in the same runtime path: an agent converges, a job fans out, a run walks
// its steps, and all three land in the event stream. Each page shows that path
// with its own object as the subject, the way ConfigFlow does for the
// configuration model, so the relation between a job and a run and an event is
// learnt by walking it rather than from three unrelated tables.
//
// Despite the name, nothing here reads the fleet: no counts, no agent list, no
// query. That is deliberate and worth saying out loud, because a diagram is the
// one surface where a stale or failed read is invisible - a chain that drew "0
// agents" after a failed fetch would be a confident lie sitting above a list
// that at least knows it is broken. The live numbers belong to the pages that
// can say why they are missing; this is the mechanism, and it is true whether or
// not the controlplane is answering.

export type FleetSubject = 'agents' | 'patch' | 'jobs' | 'runs' | 'events'

const chains: Record<FleetSubject, FlowChain> = {
  agents: {
    label: 'how an agent enrols and converges',
    stages: [
      { label: 'a host enrols', hint: "the organisation's agent token", icon: Server },
      {
        label: 'agent',
        hint: 'reports facts, converges on its interval',
        icon: Server,
        subject: true,
      },
      { label: 'profiles and values', hint: 'match its facts', icon: Layers, to: '/profiles' },
      { label: 'tasks and events', hint: 'what it reported back', icon: Activity, to: '/events' },
    ],
    docs: 'statuses',
    detail: (
      <>
        an agent enrols once, then reports its facts and converges on its own interval with nobody
        driving it. status answers how recently it last spoke, not whether its configuration is
        right: a host can be online and still failing every converge, which is what the converge
        column beside it is for. what it should be running comes from the{' '}
        <Link to="/profiles" className="prose-link">
          profiles
        </Link>{' '}
        whose selectors match the facts it reported.
      </>
    ),
  },
  patch: {
    label: 'how patch exposure is reported and closed',
    stages: [
      {
        label: 'agent facts',
        hint: 'pending_updates, security_updates',
        icon: Server,
        to: '/agents',
      },
      { label: 'patch posture', hint: 'per host', icon: ShieldAlert, subject: true },
      { label: 'hosts waiting', hint: 'on updates already known', icon: AlertTriangle },
      { label: 'converge them', hint: 'konfig run converge', icon: RefreshCw, to: '/jobs' },
    ],
    docs: 'templating',
    detail: (
      <>
        this page reads facts the agent already reports rather than asking the fleet anything:
        nothing here refreshes a package index, so the counts are as fresh as each host&apos;s own
        metadata and no fresher. that is also why it only reports exposure - closing it is a
        converge, which makes it a{' '}
        <Link to="/jobs" className="prose-link">
          job
        </Link>{' '}
        like any other fan-out.
      </>
    ),
  },
  jobs: {
    label: 'how a job fans out to the agents that match it',
    stages: [
      { label: 'a trigger', hint: 'cli, schedule, reactor, or step', icon: Zap },
      { label: 'job', hint: 'one fan-out', icon: Zap, subject: true },
      { label: 'matching agents', hint: 'run the function', icon: Server, to: '/agents' },
      { label: 'what came back', hint: 'one task per agent', icon: History },
    ],
    docs: 'cli',
    detail: (
      <>
        a job is one fan-out and its results: the same record whether a person typed{' '}
        <code className="text-ui">konfig run</code>, a{' '}
        <Link to="/automation/schedules" className="prose-link">
          schedule
        </Link>{' '}
        fired, a{' '}
        <Link to="/automation" className="prose-link">
          reactor
        </Link>{' '}
        answered a beacon, or an orchestration reached a step. agents are dispatched to in waves, so
        a job can be stopped before its next one rather than only after the damage.
      </>
    ),
  },
  runs: {
    label: 'how a run walks an orchestration step by step',
    stages: [
      {
        label: 'a schedule or the cli',
        hint: 'sets it off',
        icon: CalendarClock,
        to: '/automation/schedules',
      },
      { label: 'run', hint: 'one execution', icon: History, subject: true },
      {
        label: 'its steps',
        hint: 'in order',
        icon: Workflow,
        to: '/automation/orchestrations',
      },
      { label: 'a job per step', hint: 'targeting its own agents', icon: Zap, to: '/jobs' },
    ],
    docs: 'orchestrations',
    detail: (
      <>
        a run is one execution of an{' '}
        <Link to="/automation/orchestrations" className="prose-link">
          orchestration
        </Link>
        , which is the ordered multi-step work a schedule or the cli sets off. each step dispatches
        its own{' '}
        <Link to="/jobs" className="prose-link">
          job
        </Link>{' '}
        against its own selector, so a run is the place to read which step a piece of work stopped
        at - the job history alone cannot say what came before it.
      </>
    ),
  },
  events: {
    label: 'how an event reaches a reactor and becomes work',
    stages: [
      { label: 'agents and the controlplane', hint: 'emit', icon: Server, to: '/agents' },
      {
        label: 'event stream',
        hint: 'lifecycle, job returns, state results, beacons',
        icon: Activity,
        subject: true,
      },
      { label: 'a reactor', hint: 'matches and fires', icon: Zap, to: '/automation' },
      {
        label: 'a job or orchestration',
        hint: 'without anyone watching',
        icon: Workflow,
        to: '/jobs',
      },
    ],
    docs: 'events',
    detail: (
      <>
        the stream is the fleet talking: every lifecycle change, job return, state result, and
        beacon, live. on its own it is a record to read after the fact — a{' '}
        <Link to="/automation" className="prose-link">
          reactor
        </Link>{' '}
        is what turns one of these into an action while nobody is looking, which is the difference
        between noticing a host went down and having already done something about it.
      </>
    ),
  },
}

// Memoised on its two string props. The chain is a module constant, so the
// panel's output only ever changes with `subject`, but it sits at the top of
// the agents and events pages, which re-render on every poll, stream event and
// filter keystroke - and each re-render rebuilt every stage and caption Link,
// each of which resolves its route location again to produce the same href.
export const FleetFlow = memo(function FleetFlow({
  subject,
  className,
}: {
  subject: FleetSubject
  className?: string
}) {
  // Each of the five has its own documentation section, so each chain names its
  // own anchor - unlike ConfigFlow, whose three objects share one.
  return <FlowChainPanel chain={chains[subject]} className={className} />
})
