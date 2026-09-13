import type { Section } from './types'

export const gettingStarted: Section = {
  id: 'getting-started',
  title: 'getting started',
  body: (
    <>
      <p>
        konfig manages machine configuration declaratively and runs commands across a fleet. a{' '}
        <strong>controlplane</strong> holds desired state and orchestrates work; an{' '}
        <strong>agent</strong> runs on each managed host and converges it. the two talk over nats,
        so an agent needs no inbound ports.
      </p>
      <p>
        <a href="#access">sign in</a> with github, or with a username and password where the
        deployment offers one. an agent registers itself when it starts and appears under{' '}
        <strong>agents</strong> within a few seconds, reporting its status, os/arch, and facts. from
        there you apply configuration, inspect desired state, and dispatch fleet runs.
      </p>
    </>
  ),
}
