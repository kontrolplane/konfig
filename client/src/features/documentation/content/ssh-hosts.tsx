import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const sshHosts: Section = {
  id: 'ssh-hosts',
  title: 'ssh hosts',
  body: (
    <>
      <p>
        a host with no installed agent can still be managed over <strong>ssh</strong>. declare an{' '}
        <code>ssh_host</code> in <a href="#config-repo">the manifest</a> with an address and{' '}
        <code>facts</code>, and the same selectors, profiles, and values target it like any agent.
        every fleet function reaches it: <code>ping</code> and <code>command</code> need nothing on
        the host, and <code>converge</code>, <code>package</code>, <code>service</code>,{' '}
        <code>file</code> and <code>query</code> copy an applier binary to the host and run the same
        code an agent runs, so the two transports cannot disagree about what a function means:
      </p>
      <CodeBlock
        code={`ssh_host "legacy-db-01" {
  address = "10.0.5.12"
  user    = "admin"       # default root
  port    = 22
  facts   = { role = "db", env = "prod" }
}`}
      />
      <p>
        agentless hosts converge on their own, like agents: the five-minute drift check sweeps them,
        and a git sync that changed anything converges them straight away. one difference comes from
        the transport rather than from a choice: an agent gets a <strong>partial</strong> converge
        after a sync, because the controlplane remembers the state it last sent that agent and can
        send only what moved, while an ssh host keeps no such record and receives its whole rendered
        state. the applier's own check-then-apply is what keeps that cheap: the connection is the
        expensive part, and a host already in its desired state reports unchanged and writes
        nothing.
      </p>
      <Callout variant="security">
        ssh dispatch needs the controlplane to hold <code>KONFIG_SSH_KEY</code> (its private key)
        and <code>KONFIG_SSH_KNOWN_HOSTS</code> (to verify host keys); every function that runs the
        applier - <code>converge</code>, <code>package</code>, <code>service</code>,{' '}
        <code>file</code>, <code>query</code> - additionally needs{' '}
        <code>KONFIG_APPLIER_BINARY</code> matching the host's os/arch. unset, ssh hosts sit out
        those functions (<code>ping</code> and <code>command</code> still run) rather than failing
        them, and with no ssh key at all they are simply not dispatched to and the drift sweep skips
        them entirely rather than logging a failure no operator can act on.
      </Callout>
    </>
  ),
}
