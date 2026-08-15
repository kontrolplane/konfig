import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { BookOpen, Braces, FileBracesCorner, Layers, Package, Server } from 'lucide-react'
import { FlowPanel, type FlowStage } from '@/components/Flow'

// The configuration model, drawn from whichever of its three objects you are
// looking at.
//
// Profiles, values, and modules are three sidebar entries and one mechanism:
// facts pick who gets what, a profile carries the config, a value carries the
// data its documents read, and a module is the config written once and included.
// Each list page shows the same chain with its own object as the subject and the
// neighbouring ones as links, so the relation is learnt by walking it rather than
// by reading three unrelated tables.

export type ConfigSubject = 'profiles' | 'values' | 'modules'

const chains: Record<ConfigSubject, { stages: FlowStage[]; detail: ReactNode }> = {
  profiles: {
    stages: [
      { label: 'agent facts', hint: 'role=web', icon: Server, to: '/agents' },
      { label: 'profile', hint: 'selector + priority', icon: Layers, subject: true },
      { label: 'renders its document', hint: 'with modules and values', icon: FileBracesCorner },
      { label: 'desired state', hint: 'converged on every match', icon: Server },
    ],
    detail: (
      <>
        a profile is a config document plus a selector: every agent whose facts match gets it, and
        the matches are merged lowest priority first, so a later profile wins a resource an earlier
        one also declares. what it renders comes from three places: its own document, the{' '}
        <Link to="/modules" className="underline underline-offset-4 hover:text-foreground">
          modules
        </Link>{' '}
        it includes (as <code className="text-xs">params.&lt;name&gt;</code>), and the{' '}
        <Link to="/values" className="underline underline-offset-4 hover:text-foreground">
          values
        </Link>{' '}
        that match the same agent (as <code className="text-xs">value.&lt;key&gt;</code>).
      </>
    ),
  },
  values: {
    stages: [
      { label: 'agent facts', hint: 'env=prod', icon: Server, to: '/agents' },
      { label: 'value', hint: 'selector + priority', icon: Braces, subject: true },
      { label: 'merged key/value data', hint: 'highest priority wins', icon: Braces },
      // The link goes where the keys are read, which is the profile and module
      // documents, so the stage is named for that rather than for the
      // `value.<key>` syntax, which would land somewhere the label did not
      // promise.
      {
        label: 'profile documents',
        hint: 'read value.<key>',
        icon: FileBracesCorner,
        to: '/profiles',
      },
    ],
    detail: (
      <>
        a value set is targeted exactly like a{' '}
        <Link to="/profiles" className="underline underline-offset-4 hover:text-foreground">
          profile
        </Link>
        , but instead of resources it carries data. every set matching an agent is merged, highest
        priority last, and what comes out is what <code className="text-xs">value.&lt;key&gt;</code>{' '}
        resolves to in that agent&apos;s profile and{' '}
        <Link to="/modules" className="underline underline-offset-4 hover:text-foreground">
          module
        </Link>{' '}
        documents. keeping the data out of the documents is what stops the same string being
        repeated across a fleet&apos;s worth of config.
      </>
    ),
  },
  modules: {
    stages: [
      { label: 'profile', hint: 'includes it with args', icon: Layers, to: '/profiles' },
      { label: 'module', hint: 'parameters', icon: Package, subject: true },
      { label: 'renders', hint: 'params, facts, values', icon: FileBracesCorner },
      { label: 'resources', hint: 'merged into the profile', icon: Layers },
    ],
    detail: (
      <>
        a module is config written once and reused: a parameterised document a{' '}
        <Link to="/profiles" className="underline underline-offset-4 hover:text-foreground">
          profile
        </Link>{' '}
        includes with args. it renders with the agent&apos;s facts, its{' '}
        <Link to="/values" className="underline underline-offset-4 hover:text-foreground">
          values
        </Link>
        , and a <code className="text-xs">params.&lt;name&gt;</code> map of those args. an included
        module expands before the profile&apos;s own document, so the profile can override what the
        module produced. a module nothing includes reaches no agent at all.
      </>
    ),
  },
}

export function ConfigFlow({ subject, className }: { subject: ConfigSubject; className?: string }) {
  const chain = chains[subject]

  return (
    <FlowPanel stages={chain.stages} className={className}>
      <p>
        {chain.detail}{' '}
        <Link
          to="/documentation"
          hash="targeting"
          className="inline-flex items-center gap-1 whitespace-nowrap underline underline-offset-4 hover:text-foreground"
        >
          <BookOpen aria-hidden className="size-3.5" />
          documentation
        </Link>
      </p>
    </FlowPanel>
  )
}
