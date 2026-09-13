import { CodeBlock } from '@/components/CodeBlock'
import type { Section } from './types'

export const orchestrations: Section = {
  id: 'orchestrations',
  title: 'orchestrations & schedules',
  body: (
    <>
      <p>
        an <strong>orchestration</strong> is an ordered, multi-agent runbook. each <code>step</code>{' '}
        fans a fleet <code>function</code> out to the agents its selector matches, optionally in
        rolling <code>batch</code>es, gated on earlier steps with <code>require</code>:
      </p>
      <CodeBlock
        code={`orchestration "rolling-deploy" {
  step "migrate-db" {
    function = "command"
    args     = { run = "/opt/app/migrate.sh" }
    requirement {
      fact     = "role"
      operator = "equals"
      value    = "db"
    }
  }
  step "restart-web" {
    function = "converge"
    require  = ["migrate-db"]
    batch    = "25%"                # rolling; a count or percent
    requirement {
      fact     = "role"
      operator = "equals"
      value    = "web"
    }
  }
}`}
      />
      <p>
        a step can also <strong>wait</strong> for the hosts it just touched to be well again before
        the next batch goes out. that is the difference between pacing a dispatch and protecting a
        service: a wave told to reboot answers its task and <em>then</em> goes away, so a rollout
        that only counts returns will take the next slice of the same service down behind a tier
        that has not come back. <code>for = &quot;online&quot;</code> waits for the agent to be
        heard from again after the wave; <code>for = &quot;converged&quot;</code> also waits for it
        to converge with nothing failed. a wave that does not make it inside <code>timeout</code>{' '}
        fails the step, which is the point.
      </p>
      <CodeBlock
        code={`orchestration "monthly-patch" {
  step "upgrade" {
    function = "command"
    args     = { run = "apt-get update && apt-get -y upgrade" }
    batch    = "25%"
    wait {
      for     = "converged"
      timeout = "20m"
    }
  }
  step "reboot" {
    function = "reboot"
    # only the hosts that say they need one
    args     = { required = "true" }
    require  = ["upgrade"]
    batch    = "25%"
    wait {
      # back, re-enrolled, and converging green
      for     = "converged"
      timeout = "20m"
    }
  }
}`}
      />
      <p>
        <code>required = &quot;true&quot;</code> asks each host at that moment rather than reading
        the <code>reboot_required</code> fact, which is cached for an hour: the wrong freshness for
        a decision taken seconds after an upgrade. <code>konfig jobs cancel</code> stops a gated run
        between waves, and while it is waiting.
      </p>
      <p>
        a failed step stops the run unless it sets <code>continue_on_failure</code>. run one on
        demand with <code>konfig orchestrations run &lt;name&gt;</code>. a <strong>schedule</strong>{' '}
        fires on a cron expression: either a fleet <code>function</code> against a selector, or a
        named <code>orchestration</code>:
      </p>
      <CodeBlock
        code={`schedule "nightly-converge" {
  cron     = "0 3 * * *"
  function = "converge"
  requirement {
    fact     = "env"
    operator = "equals"
    value    = "prod"
  }
}

schedule "weekly-deploy" {
  cron          = "0 2 * * 0"
  orchestration = orchestration.rolling-deploy
}`}
      />
    </>
  ),
}
