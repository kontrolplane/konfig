import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const access: Section = {
  id: 'access',
  title: 'organisation & access',
  body: (
    <>
      <p>
        every route is guarded and everything is org-scoped (agents, profiles, values, modules, the
        file store, the git source, and secrets) belongs to an <strong>organisation</strong>. sign
        in with github, or with a username and password when the deployment configures{' '}
        <code>BASIC_AUTH_USER</code> and <code>BASIC_AUTH_PASSWORD</code>; the login page offers
        only the methods that actually work on that stack.
      </p>
      <p>
        each member holds a <strong>role</strong>. <code>owner</code> and <code>admin</code> are{' '}
        <strong>managers</strong>: they invite people, manage teams, and change roles.{' '}
        <code>member</code> is everyone else. only an owner may grant or take away another owner,
        and the last owner cannot be demoted or removed, so an org is never left without one.
      </p>
      <p>
        invite from <strong>access → users</strong> with the role the person should land on. the
        invite is a link carrying a token; accepting it joins that organisation.{' '}
        <strong>teams</strong> group members and agents (attach an agent to a team from its settings
        tab) so a large fleet is navigable by who looks after what.
      </p>
      <Callout>
        konfig sends no email, and will not: the link is the invitation and you hand it over
        yourself. an SMTP configuration is a dependency, a deliverability problem and a second thing
        to run, in exchange for saving one paste - and a deployment that cannot reach the public
        internet is a deployment where invitations silently stop arriving. the link is a{' '}
        <strong>credential</strong>, so treat it as one: it works <strong>once</strong>, expires
        after <strong>seven days</strong>, and revoking it from the same page stops it immediately.
        pending invitations stay listed with their link, so closing the tab does not lose it.
      </Callout>
      <Callout>teams are organisation, not permission: a role is what gates writes.</Callout>
      <p>
        an agent joins with that org's <strong>agent token</strong>, shown on the organisation page,
        and that token is a <strong>bootstrap credential only</strong>. on first boot an agent
        generates a keypair, exchanges the token once for a credential of its own, and uses that
        from then on: the org token can no longer act as an agent that has enrolled, so holding it
        does not let anyone claim a host already in the fleet and be sent its rendered state.
        revoking one agent (<code>konfig enrolments revoke &lt;agent&gt;</code>) costs nothing to
        the rest, where rotating a shared token would mean redeploying the fleet.
      </p>
      <CodeBlock
        language="bash"
        code={`konfig enrolments                  # who has enrolled
konfig enrolments pending          # waiting for approval
konfig enrolments approve web-01
konfig enrolments revoke web-01    # the host must enrol again`}
      />
      <Callout variant="security">
        an agent id already enrolled with a <strong>different</strong> key is refused: that is
        either a second host claiming the identity or one that lost its key, and the two cannot be
        told apart from the controlplane, so it takes a deliberate revoke. the same key is
        re-issued, so a rebuilt host recovers on its own. set <code>AGENT_ACCEPTANCE=manual</code>{' '}
        to hold new agents for approval instead of enrolling them on presentation of the token.
      </Callout>
      <p>
        every write path is recorded in an append-only <strong>audit log</strong>: a converge, an
        apply, a fleet run, a git-source change, an orchestration, a secret reveal. an entry names
        the actor and its kind, since most fleet work is not a person clicking something (a{' '}
        <a href="#orchestrations">schedule</a> fires on cron, a <a href="#events">reactor</a>{' '}
        answers a beacon, a forge webhook starts a sync), the target it touched, and whether the
        attempt succeeded, failed, or was <strong>denied</strong>. read it under{' '}
        <strong>access &rsaquo; audit</strong> in the console, or at <code>GET /audit</code>,
        filtered by action, actor, and time window. manager-only, and read-only by construction:
        there is no route that edits or deletes an entry.
      </p>
      <Callout variant="security">
        an entry carries structured context (a selector, a job id, a target count) and deliberately
        never the arguments themselves: a command line or a rendered value can hold a secret, and
        this log is readable by anyone who can read the organisation. entries prune with{' '}
        <code>RETENTION_DAYS</code>; ship them elsewhere if you need a longer horizon.
      </Callout>
    </>
  ),
}
