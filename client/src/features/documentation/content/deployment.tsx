import { CodeBlock } from '@/components/CodeBlock'
import { Callout } from '../components/Callout'
import type { Section } from './types'

export const deployment: Section = {
  id: 'deployment',
  title: 'running & modes',
  body: (
    <>
      <p>
        the controlplane requires postgres: <code>DATABASE_URL</code> is mandatory and startup fails
        with one line when it is unset. there used to be a second, in-memory mode for local
        development, and it was removed rather than fixed - every route that mattered went through a
        database that was not there, so authentication was off, the git source could not sync, and
        no configuration could be rendered. a mode that cannot converge a host is not a mode.{' '}
        <code>compose.yaml</code> brings up a local postgres for development.
      </p>
      <p>
        an agent needs only an outbound <code>NATS_URL</code> and, to join an organisation, that
        org's enrolment token as <code>AGENT_TOKEN</code> (the global token leaves it unassigned).
        the token is used <a href="#access">once</a>: the agent keeps its own identity under{' '}
        <code>KONFIG_STATE_DIR</code> (<code>/etc/konfig</code> by default) and presents that
        afterwards. add custom facts with <code>AGENT_FACTS</code>:
      </p>
      <CodeBlock
        language="bash"
        code={`# controlplane
PORT=10720 NATS_URL=nats://token@nats:4222 \\
  DATABASE_URL=postgres://... ./controlplane

# agent
NATS_URL=nats://token@nats:4222 AGENT_TOKEN=<org-token> \\
  AGENT_FACTS=role=web,env=prod ./agent`}
      />
      <p>
        provisioning a host is the same three variables through <code>install.sh</code>, which picks
        the binary for the host's architecture, verifies it against the release's{' '}
        <code>SHA256SUMS</code>, writes <code>/etc/konfig/agent.env</code> at <code>0600</code> and
        installs a systemd unit. <code>KONFIG_VERSION</code> pins a release rather than taking the
        newest:
      </p>
      <CodeBlock
        language="conf"
        code={`#cloud-config
packages: [curl, ca-certificates]

runcmd:
  - |
    curl -fsSL \\
    https://raw.githubusercontent.com/kontrolplane/konfig/main/install.sh \\
    | KONFIG_VERSION='v0.1.0' \\
      KONFIG_NATS_URL='nats://<token>@nats.example.com:4222' \\
      KONFIG_AGENT_TOKEN='<org-enrolment-token>' \\
      KONFIG_AGENT_FACTS='role=web,environment=production' \\
      sh`}
      />
      <p>
        two things bite when this is baked into an image. first,{' '}
        <strong>the enrolment token ends up in cloud metadata</strong>, which is readable by
        anything running on the instance, so fetch it from the provider's secret store in{' '}
        <code>runcmd</code> rather than writing it into user-data.
      </p>
      <p>
        second,{' '}
        <strong>
          do not capture <code>/etc/konfig</code> in the image
        </strong>
        : the agent generates its keypair there on first boot, so a snapshot taken afterwards gives
        every clone the same private key. konfig does not refuse that - each clone has its own agent
        id, so each enrols normally - but they then share one identity, and revoking any one of them
        leaves the rest holding its key. the controlplane says so when it happens, in the log, the
        audit trail and <code>konfig_agent_shared_keys_total</code>. snapshot before the agent's
        first run, or clear <code>agent.key</code> and <code>agent.credential</code> in the image
        cleanup step.
      </p>
      <p>a few knobs tune how the controlplane behaves over time:</p>
      <ul>
        <li>
          <strong>DRIFT_INTERVAL</strong>: seconds between drift checks, the sweep that re-applies
          desired state to every online agent. defaults to 300; <code>0</code> turns it off, which
          leaves converges to git sync, reactors, and schedules, so self-healing only happens when
          one of those fires.
        </li>
        <li>
          <strong>CONVERGE_ON_SYNC</strong>: <code>false</code> stops a changed{' '}
          <a href="#config-repo">git sync</a> from converging online agents immediately; the drift
          check rolls the change out instead.
        </li>
        <li>
          <strong>RETENTION_DAYS</strong>: prunes task, job, orchestration-run, and audit history
          older than that many days, on an hourly sweep. unset keeps everything; desired state and
          config objects are never pruned.
        </li>
        <li>
          <strong>LOG_LEVEL</strong> and <strong>JWT_TOKEN_EXPIRY</strong>: log verbosity, and how
          long a session token stays valid.
        </li>
      </ul>
      <p>
        three endpoints are public, like a health check has to be: <code>/health</code>,{' '}
        <code>/version</code> (the build a controlplane is running, for diagnosing skew mid-
        rollout), and <code>/metrics</code>, which serves prometheus text. metrics are fleet-wide
        counts only, never per-organisation data: no organisation id, no repo url, no agent id, no
        resource name. the full set, grouped by the four things a controlplane does:
      </p>
      <ul>
        <li>
          <strong>process</strong>: <code>konfig_up</code>, <code>konfig_build_info</code> (version,
          commit and go version as labels), <code>konfig_agents</code> by status,{' '}
          <code>konfig_db_connections</code> by state, <code>konfig_db_wait_total</code>.
        </li>
        <li>
          <strong>http</strong>: <code>konfig_http_requests_total</code> by method, route template
          and status, <code>konfig_http_request_duration_seconds</code>,{' '}
          <code>konfig_http_requests_in_flight</code>.
        </li>
        <li>
          <strong>agents &amp; execution</strong>: <code>konfig_agent_auth_total</code>,{' '}
          <code>konfig_enrolments_total</code> by outcome,{' '}
          <code>konfig_agent_shared_keys_total</code>, <code>konfig_tasks_dispatched_total</code> by
          type, <code>konfig_task_dispatch_failures_total</code>,{' '}
          <code>konfig_task_timeouts_total</code>, <code>konfig_jobs_total</code> and{' '}
          <code>konfig_job_targets_total</code> by function, <code>konfig_converges_total</code> by
          result, <code>konfig_converge_resources_total</code> by outcome,{' '}
          <code>konfig_converge_duration_seconds</code>, <code>konfig_nats_connected</code>,{' '}
          <code>konfig_nats_reconnects_total</code>.
        </li>
        <li>
          <strong>sweeps &amp; git</strong>: <code>konfig_drift_sweeps_total</code>,{' '}
          <code>konfig_drift_sweep_agents</code>, <code>konfig_drift_sweep_duration_seconds</code>{' '}
          (a sweep is paced across the drift interval by design, so a long one is not a slow one),{' '}
          <code>konfig_git_syncs_total</code> by outcome, <code>konfig_git_sources</code>,{' '}
          <code>konfig_git_sources_failing</code>, <code>konfig_git_sync_age_seconds</code>.
        </li>
      </ul>
      <p>
        three of them answer "is konfig healthy" on their own and are worth alerting on before
        anything else: <code>konfig_git_sync_age_seconds</code> climbing means the fleet is
        converging on a stale commit, <code>konfig_task_dispatch_failures_total</code> rising means
        work is not reaching hosts, and <code>konfig_nats_connected</code> at 0 means none of it is.
        a starter dashboard and those three alerts ship in <code>examples/grafana/</code>.
      </p>
      <Callout variant="security">
        the agent converges with the privileges it runs as, and credentials cross the network:
        terminate tls in front of the controlplane and secure the nats connection in production.
        treat the enrolment token as an access boundary, not a sandbox.
      </Callout>
    </>
  ),
}
