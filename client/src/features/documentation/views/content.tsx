import type { ReactNode } from 'react'
import { ShieldCheckIcon } from 'lucide-react'
import { CodeBlock } from '@/components/CodeBlock'

import { Callout } from '../components/Callout'
import { StatusRow } from '../components/StatusRow'

// A flow diagram: box-drawing text with no grammar to colour, set tighter than
// the code samples so its vertical strokes join up from one row to the next.
function Diagram({ code }: { code: string }) {
  return <CodeBlock code={code} language="text" className="[&_pre]:leading-tight" />
}

// The reference's own copy, kept out of the view that renders it.
//
// Split out for the same reason features/legal does it: the sections are one
// long document, the shell around them is thirty lines of layout and a
// scroll-spy, and with both in one file the page was 1353 lines - the largest
// in the client, and long past the point where a reviewer can see what changed
// in the chrome versus what changed in the prose. The move itself was
// mechanical - the only copy that changed is the requisites list, which was
// missing `on_fail`, and the guards paragraph under it (see there).
//
// Sections are data rather than markup so the table of contents and the body
// cannot disagree: the nav and the sections are the same array, so a section
// that is added, removed or renamed cannot be reachable from one and not the
// other. Copy is written lowercase, because index.css lowercases every heading
// and writing it in the source is the only way the file reads like the screen;
// `code`/`pre` and inputs keep their real case, so an HCL keyword or an env var
// inside a <code> is safe as written.
export type Section = { id: string; title: string; body: ReactNode }

export const sections: Section[] = [
  {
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
          <strong>agents</strong> within a few seconds with its status, os/arch and facts (where the
          deployment sets <code>AGENT_ACCEPTANCE=manual</code>, once it is accepted). configuration
          comes from the <a href="#config-repo">config repo</a>. the console shows each agent's
          desired state and the results of its converges and jobs, and <a href="#cli">the cli</a>{' '}
          dispatches commands across the fleet.
        </p>
      </>
    ),
  },
  {
    id: 'how-it-works',
    title: 'how it works',
    body: (
      <>
        <p>
          every flow in konfig is a path through the same few pieces. the diagrams below follow each
          one from what starts it to what it leaves behind; the sections after them say how to use
          it.
        </p>
        <h3>the pieces</h3>
        <p>
          the controlplane and the agents never talk to each other directly: both hold a connection
          to nats and speak on the subjects below. the controlplane answers the three that agents
          send on in a queue group, so several controlplanes share the fleet's traffic. events stay
          on the controlplane's side: an agent cannot subscribe to them. hosts that cannot run an
          agent are reached over ssh instead (see <a href="#ssh-hosts">ssh hosts</a>).
        </p>
        <Diagram
          code={`cli · console · http api        git repo: konfig.hcl, files/
           │                                 │
           │ http                            │ poll every 2m, or webhook
           ▼                                 ▼
┌────────────────────────────────────────────────┐   ┌──────────┐
│                  controlplane                  │──►│ postgres │
│  git sync · render · drift · jobs · reactors · │   └──────────┘
│  orchestrations · schedules                    │
└──────────────┬──────────────────────────┬──────┘
               │ nats                     │ ssh
               ▼                          ▼
        ┌─────────────┐          ┌──────────────────┐
        │    nats     │          │    ssh hosts     │
        └──────┬──────┘          │  (no agent runs) │
               │                 └──────────────────┘
      ┌────────┼────────┐
      ▼        ▼        ▼
    agent    agent    agent      one nats connection each,
                                 no listening port

subject                          pattern        direction
───────────────────────────────  ─────────────  ────────────────────
agents.enrol                     request/reply  agent → controlplane
agent.<id>                       publish        controlplane → agent
controlplane                     queue group    agent → controlplane
artifacts.get                    request/reply  agent → controlplane
events.<org>.<category>.<name>   jetstream      controlplane only`}
        />
        <h3>an agent joining</h3>
        <p>
          an agent proves itself once with the organisation's token and from then on speaks with a
          credential of its own, so revoking one host leaves every other alone. its facts travel as
          a fingerprint unless they change, which keeps a quiet fleet's heartbeats small (see{' '}
          <a href="#statuses">agent status</a>).
        </p>
        <Diagram
          code={`agent                                    controlplane
│                                               │
│  first boot: generate an ed25519 key,         │
│  keep it in <state dir>/agent.key (0600)      │
│                                               │
│── agents.enrol: id, org token, public key ───►│
│                                               │  AGENT_ACCEPTANCE=manual:
│                                               │  pending until accepted
│◄──────────────────────────────── credential ──│  only its hash is kept
│  saved to agent.credential and sent in        │
│  place of the org token from now on           │
│  (enrolment failed? keep the org token,       │
│  retry every 5s, backing off to 2m)           │
│                                               │
│  subscribe agent.<id>                         │
│── register: full facts ──────────────────────►│  store the agent
│                                               │  agent.registered
│◄─────────────────────── task "state" (fast) ──│  first converge
│                                               │
│  every 10s, plus up to 3s of jitter:          │
│── heartbeat: facts hash [+ facts] ───────────►│
│  facts ride along when they change, and       │
│  at least every 2 minutes regardless          │
│                                               │
│◄───────────────────────────── facts_request ──│  hash is not the
│── heartbeat: full facts ─────────────────────►│  one on record`}
        />
        <h3>a push to the config repo</h3>
        <p>
          everything an organisation declares enters konfig through the config repo; a per-agent{' '}
          <code>konfig apply</code> is the only way around it. a sync that changes nothing is silent
          and converges nobody; one that does sends each agent only what changed (see{' '}
          <a href="#config-repo">the config repo</a>).
        </p>
        <Diagram
          code={`git push ──► webhook ──┐
every 2 minutes ───────┼──► git sync (one at a time per org)
konfig git-source sync ┘          │
                                  │ clone the branch, parse konfig.hcl,
                                  │ reconcile the org to match it:
                                  │ profiles · values · modules ·
                                  │ reactors · orchestrations ·
                                  │ schedules · ssh hosts · files/
                                  ▼
                        anything changed? ── no ──► done, no event
                                  │ yes
                                  ▼
                        config.synced
                                  │  CONVERGE_ON_SYNC=false stops here
                                  ▼
                        partial converge of every online agent in
                        the org, and a converge of its ssh hosts`}
        />
        <h3>what an agent is sent</h3>
        <p>
          each agent's desired state is rendered from the facts it reported: they pick the values
          and profiles that apply, and the profiles pull in their modules (see{' '}
          <a href="#targeting">profiles, values &amp; modules</a> and{' '}
          <a href="#templating">facts &amp; templating</a>).
        </p>
        <Diagram
          code={`agent facts
    │
    ├──► values whose selector matches
    │       merged by priority, the highest wins a key
    │       ENC[...] · env:// · file:// opened here, only for a state
    │       that is sent to an agent
    │
    ├──► profiles whose selector matches, lowest priority first
    │       each one: its modules (their args as params.<arg>), then
    │       its own document, templated with each fact, agent_id,
    │       name and value.<key>
    │
    ▼
layers merged, a later one wins a resource   ◄── state applied to this
    │                                             agent by hand, last
    ▼
konfig:// files: templated ones inlined, the rest sent as a sha256
    │
    ▼
desired state`}
        />
        <h3>a converge</h3>
        <p>
          desired state is always pushed: an agent never converges on a timer of its own. how much
          of it travels depends on what asked for it, and on the agent every resource is checked
          before it is touched, so a converge that finds nothing to do costs almost nothing (see{' '}
          <a href="#requisites">requisites &amp; ordering</a>).
        </p>
        <Diagram
          code={`desired state
    │   compared with what this agent was last sent (the dispatch
    │   tracker, kept in postgres so it survives a restart)
    ▼
mode     what travels                             used by
───────  ───────────────────────────────────────  ──────────────────
partial  changed resources + their requisite      git sync, apply
         group; nothing when nothing changed
fast     the whole state; the agent skips it      registration, an
         if it matches its last clean converge    agent back online
full     the whole state, every resource checked  drift, reactors
    │
    │  agent.<id>   task "state"
    ▼
agent, resource by resource in requisite order:

    check ── already matches? ── yes ──► unchanged
      │ no
      ▼
    fix it     konfig:// content comes from the local cache by
      │        sha256, else artifacts.get (verified, cached 0600)
      ▼
    changed or failed: resources that watch it, or name it in
      │   on_changes / on_fail, act on that when their turn comes
      ▼
task_result ──► controlplane: secrets scrubbed, stored ──► state.result`}
        />
        <h3>drift</h3>
        <p>
          the drift sweep is what catches a change somebody made by hand. every online agent gets a
          full converge once per interval, at its own point in it, so the fleet is never all checked
          at once.
        </p>
        <Diagram
          code={`every DRIFT_INTERVAL seconds (default 300, 0 turns it off)
    │
    ├──► online agents, each at a fixed slot in the interval
    │    (a hash of its id), 16 at a time (DRIFT_WORKERS)
    │        └──► render ──► full converge ──► drift corrected
    │
    └──► ssh hosts, 4 at a time
             └──► render ──► copy the state over ──► konfig-agent apply`}
        />
        <h3>planning a branch</h3>
        <p>
          a plan runs the same render path against a branch and stops before anything is sent, which
          is what makes it safe to run on every pull request. agents that have never converged are
          reported as such, and ssh hosts are not planned (see <a href="#cli">cli</a>).
        </p>
        <Diagram
          code={`konfig plan --ref my-branch          (or the bundled github action)
    │
    ▼
POST /plan ──► clone the ref ──► parse its konfig.hcl
    │
    ▼  for every agent in the org
render with the branch's profiles, values and modules
    │
    ▼
diff against what that agent was last sent
    │   one line per resource: added · removed · changed
    │   names only, never contents; nothing is dispatched
    ▼
exit 0   nothing changes      exit 1   the plan itself failed
exit 4   something changes    exit 2   usage error
                              exit 3   controlplane unreachable`}
        />
        <h3>a fleet run</h3>
        <p>
          a fleet run sends one function (a command, a package or service action, a query, a
          converge) to every agent a selector picks, now. a run is a job: it is recorded, its
          results stream back as they land, and it can be cancelled between waves or re-run against
          only the hosts it failed on.
        </p>
        <Diagram
          code={`konfig run --fact role=edge [--batch 10%] command '...'
    │
    ▼
POST /run ──► allowed? ── no ──► refused, and audited as denied
    │ yes
    ▼
facts select the agents ──► job recorded
    │
    ├── no --batch: every agent gets its task at once
    │
    └── --batch 5 or 10%: in waves
          wave 1 ──► agent.<id> task ──► task_result ───┐
          wave 2    after wave 1, or 2m at most         │
          ...       cancel stops the next wave          │
                                                        ▼
GET /jobs/<id>/stream (sse) ──► the cli prints each result as it lands

no result within 5m ──► task failed     rerun ──► the failed agents only`}
        />
        <h3>a beacon firing a reactor</h3>
        <p>
          a beacon watches one condition on a host and a reactor turns the event it emits into an
          action, with nobody in the loop (see <a href="#events">events &amp; reactors</a>).
        </p>
        <Diagram
          code={`agent: a beacon checks its condition on an interval (default 10s)
    │  the condition changed and held for 2 polls: one event per
    ▼  change, not one per poll
event ──► controlplane ──► events.<org>.beacon.<event>
                           (service_down, file_changed, disk_high, ...)
                                  │
                                  ▼
                  reactors matching its category and event
                                  │  reactor.fired
                                  │  5s cooldown per reactor and agent
        ┌─────────────────────────┼──────────────────────────┐
        ▼                         ▼                          ▼
    converge                  run                        webhook
    that agent, full          a function, as a job       3 tries, signed
                                                         when a secret
                                                         is set`}
        />
        <h3>orchestrations &amp; schedules</h3>
        <p>
          an orchestration runs its steps in order, each one a job gated on the ones it requires. a
          schedule fires an orchestration, or a single function, on a cron (see{' '}
          <a href="#orchestrations">orchestrations &amp; schedules</a>).
        </p>
        <Diagram
          code={`schedule (cron, checked every 30s) ──┐
konfig orchestrations run · api ─────┴──► orchestration run
                                              │  orchestration.started
                                              ▼
                          steps sorted by require (a cycle is an error)
                                              │
    ┌─────────────────────────────────────────┘
    ▼
step ──► job (optional batch and health gate) ──► orchestration.step
    │
    ├── succeeded ──────────────► on to the next step
    ├── failed ─────────────────► the rest are skipped, the run fails
    │                             (unless continue_on_failure)
    └── a requisite didn't pass ─► skipped
    ▼
orchestration.completed   with failed and skipped counts, failed_step`}
        />
        <h3>secrets</h3>
        <p>
          a sealed value is opened only on the way to a host and scrubbed from everything that comes
          back (see <a href="#secrets">secrets</a>).
        </p>
        <Diagram
          code={`konfig seal --value 's3cr3t' ──► ENC[...] ──┐
                                            │  committed to the config repo;
                                            │  git sync stores it still sealed
env://NAME · file:///path ──────────────────┤  where SECRETS_ENV_ALLOW and
                                            │  SECRETS_FILE_ROOT allow them
                                            ▼
                      opened while rendering a host's values for
                      dispatch; never returned by the api
                                            │
                                            ▼
          agent ──► task_result ──► scrubbed before it is stored`}
        />
      </>
    ),
  },
  {
    id: 'applying',
    title: 'applying configuration',
    body: (
      <>
        <p>
          what an agent converges to is written in <strong>hcl</strong>: a document of resources,
          one labelled block each, in the style of a docker bake file. host-specific values come in
          through hcl's own <code>${'{...}'}</code> interpolation, evaluated per agent (see{' '}
          <a href="#templating">facts &amp; templating</a>).
        </p>
        <CodeBlock
          code={`package "traefik" {
  ensure = "present"
}

file "traefik_config" {
  path    = "/etc/traefik/traefik.yml"
  content = <<-EOT
    entryPoints:
      web:
        address: ":80"
  EOT
  mode    = "0644"
  require = [package.traefik]
}

service "traefik" {
  ensure = "running"
  watch  = [file.traefik_config]   # restart when the config changes
}`}
        />
        <Callout>
          multiline file content uses an hcl heredoc: <code>&lt;&lt;-EOT ... EOT</code>. the{' '}
          <code>&lt;&lt;-</code> form strips leading indentation, and <code>${'{...}'}</code>{' '}
          interpolation still applies inside it.
        </Callout>
        <p>
          documents normally live in the <a href="#config-repo">config repo</a> and reach agents
          through <a href="#targeting">profiles and modules</a>. a manager can also push one
          straight to a single agent, as an override layered on top of the profiles that match it:
        </p>
        <CodeBlock language="bash" code={`konfig apply -f traefik.hcl --agent web-01`} />
        <p>
          the result is the agent's <strong>desired state</strong>: stored by the controlplane, sent
          again whenever the agent starts, and fully re-converged every five minutes to repair drift
          (the cadence is{' '}
          <a href="#deployment">
            <code>DRIFT_INTERVAL</code>
          </a>
          ). resources are idempotent: the agent reports <code>changed</code> the first time and{' '}
          <code>unchanged</code> after.
        </p>
        <p>
          resources reference each other to order a converge and react to change, with the{' '}
          <code>require</code>, <code>watch</code>, <code>on_changes</code> and <code>on_fail</code>{' '}
          requisites covered <a href="#requisites">below</a>.
        </p>
        <Callout>
          to preview a converge without writing anything, <strong>test</strong> reports what{' '}
          <em>would</em> change, per resource: <code>konfig test --agent &lt;id&gt;</code> for one
          agent, or <code>--profile &lt;name&gt;</code> for every online agent a profile matches.
        </Callout>
      </>
    ),
  },
  {
    id: 'resource-types',
    title: 'resource types',
    body: (
      <>
        <p>
          each resource is a block labelled with its name, and <code>ensure</code> selects the
          target state where the type has one. the types are:
        </p>
        <ul>
          <li>
            <strong>file</strong>: a file, directory, symlink, or absence (<code>ensure</code> is{' '}
            <code>file</code>, <code>directory</code>, <code>symlink</code> or <code>absent</code>).
            give it inline <code>content</code>, or pull it from the{' '}
            <a href="#file-store">file store</a> with <code>source</code>. a <code>validate</code>{' '}
            command checks the new content before it replaces the old.
          </li>
          <li>
            <strong>package</strong>: present or absent via the host's package manager
            (apk/apt/dnf/yum, auto-detected), optionally pinned to a <code>version</code> so an
            out-of-band upgrade is drift.
          </li>
          <li>
            <strong>service</strong>: running or stopped via the host's init system
            (systemd/openrc/sysv), plus <code>enabled</code> for boot persistence, converged
            separately so a hand-disabled unit is drift rather than silence.
          </li>
          <li>
            <strong>command</strong>: the escape hatch for what no other type covers. without a{' '}
            <code>creates</code>, <code>unless</code> or <code>only_if</code>{' '}
            <a href="#requisites">guard</a> it runs on every converge. every type takes the same
            guards, not just this one.
          </li>
          <li>
            <strong>user / group</strong>: local accounts and groups, with uid/gid, and for a user
            its shell, home and <code>authorized_keys</code>.
          </li>
          <li>
            <strong>cron</strong>: a managed crontab entry keyed by name.
          </li>
          <li>
            <strong>git / archive</strong>: clone a repo and keep it at a revision, or download a
            tarball over http(s), check its <code>sha256</code>, and extract it.
          </li>
          <li>
            <strong>sysctl / mount / kernel_module</strong>: kernel and mount state.{' '}
            <code>persist = true</code> on a <code>sysctl</code> or a <code>mount</code> converges
            the drop-in under <code>/etc/sysctl.d</code> or the <code>/etc/fstab</code> entry
            alongside the running value, so a reboot does not undo it. without it the resource
            manages the running system only.
          </li>
          <li>
            <strong>line_in_file / block_in_file</strong>: one line, or a block between marker
            comments, inside a file konfig does not otherwise manage. a <code>regexp</code> picks
            the existing line a <code>line_in_file</code> replaces, so a directive is changed in
            place rather than appended twice.
          </li>
          <li>
            <strong>pkgrepo</strong>: a third-party package repository, with its signing key. one
            declaration renders as a <code>deb822</code> stanza on apt hosts, a <code>.repo</code>{' '}
            section on rpm hosts, and a line in <code>/etc/apk/repositories</code> on alpine, so a
            repository is declared once rather than per distribution. the key belongs inline in the
            document, where it is reviewed in the pull request that adds the repository.
          </li>
          <li>
            <strong>systemd_unit</strong>: a unit file, the <code>daemon-reload</code> that makes
            systemd see a change to it, and the enablement and run state that follow. a name with no
            suffix is a <code>.service</code>; timers are units like any other, so{' '}
            <code>systemd_unit "backup.timer"</code> is how a timer is declared.
          </li>
          <li>
            <strong>beacon</strong>: a watcher rather than a resource. the agent polls a file, a
            service or a disk's usage and emits a fleet <a href="#events">event</a> when it changes.
          </li>
        </ul>
        <Callout>
          <strong>naming</strong>: a name konfig owns uses underscores:{' '}
          <code>file "traefik_config"</code>, <code>command "bootstrap_app"</code>. a name the{' '}
          <em>host</em> owns keeps the host's own spelling, because it has to match what the system
          calls it: a <code>package</code>, <code>service</code>, <code>user</code>,{' '}
          <code>group</code>, <code>kernel_module</code>, <code>sysctl</code>, <code>mount</code>,{' '}
          <code>pkgrepo</code> or <code>systemd_unit</code> label is <code>ca-certificates</code>,{' '}
          <code>systemd-resolved</code> or <code>my-app.service</code> if that is what the host
          calls it. <code>konfig validate</code> warns on a dashed konfig-owned name and says
          nothing about the rest.
        </Callout>
        <p>a few examples across the catalogue:</p>
        <CodeBlock
          code={`file "app_dir" {
  path   = "/opt/app"
  ensure = "directory"
  mode   = "0755"
}

user "deploy" {
  ensure          = "present"
  shell           = "/bin/bash"
  authorized_keys = ["ssh-ed25519 AAAA... deploy@konfig"]
}

git "app" {
  repository = "https://github.com/acme/app.git"
  path       = "/opt/app/src"
  revision   = "v1.4.0"   # branch, tag, or sha
}`}
        />
        <CodeBlock
          code={`command "bootstrap" {
  run     = "/opt/bootstrap.sh"
  creates = "/opt/.bootstrapped"
}

cron "backup" {
  ensure   = "present"
  command  = "/usr/local/bin/backup.sh"
  schedule = "0 3 * * *"
  user     = "root"
}`}
        />
      </>
    ),
  },
  {
    id: 'requisites',
    title: 'requisites & ordering',
    body: (
      <>
        <p>
          resources reference each other by id (<code>&lt;type&gt;.&lt;name&gt;</code>) to order a
          converge and react to change. a converge is one ordered run: every resource named in a
          requisite is applied before the resource that names it. a cycle, or a requisite naming a
          resource the merged state does not contain, fails the converge before anything is applied.
        </p>
        <ul>
          <li>
            <strong>require</strong>: run this resource after the named ones, and skip it if any of
            them failed or was skipped.
          </li>
          <li>
            <strong>watch</strong>: order like <code>require</code>; on a <code>service</code>, also
            restart it when a watched resource changed. a service declared{' '}
            <code>ensure = "stopped"</code> is never restarted by a watch.
          </li>
          <li>
            <strong>on_changes</strong>: run this resource only when a named resource changed.
          </li>
          {/* on_fail was missing from this list, and it is the requisite the
              other three cannot stand in for: it is what lets a converge roll
              back or raise an alarm on its own (pkg/types/resource.go says so,
              and it is a real hcl attribute on every kind - pkg/config has an
              OnFail field on each of them). A reader working from this list
              would have concluded konfig has no failure handler. */}
          <li>
            <strong>on_fail</strong>: run this resource only when a named resource failed. this is
            how a converge rolls back or raises an alarm by itself; the failure is the
            handler&rsquo;s trigger, so it does not skip it.
          </li>
        </ul>
        <CodeBlock
          code={`package "traefik" { ensure = "present" }

file "traefik_config" {
  path    = "/etc/traefik/traefik.yml"
  content = <<-EOT
    log:
      level: INFO
  EOT
  require = [package.traefik]     # write config after the package is present
}

service "traefik" {
  ensure = "running"
  watch  = [file.traefik_config]  # restart traefik when its config changed
}`}
        />
        <p>
          a requisite names the resource it depends on, as above. quoting the id (
          <code>require = ["package.traefik"]</code>) means the same thing, but a bare reference is
          checked as the document is parsed, so a typo fails there instead of at converge. a name
          that is not a bare identifier (a <code>mount</code> is labelled by its mount point) is
          reached with <code>mount["/srv/backups"]</code>. a bare reference only resolves resources
          declared in the same document, so to depend on one from another profile or module, quote
          its id.
        </p>
        <p>
          the converge report names each resource's outcome, for example{' '}
          <code>file.traefik_config: changed</code> and{' '}
          <code>service.traefik: restarted (watch)</code>.
        </p>
        {/* The guards were documented only on the `command` bullet above, which
            reads as "guards are a command thing" - and that is the reading that
            sends an operator to wrap a perfectly good file or service in a
            shell command to get a condition onto it. They sit on every kind
            (pkg/types/resource.go says so in as many words, and the README
            lists them that way). The no-op/skip distinction is here for the
            same reason: `unchanged` and `skipped` are two of the four outcomes
            the converge report counts, and a reader who expects a satisfied
            guard to count as skipped will misread every report they see. */}
        <p>
          separate from the requisites are three guards, and every kind takes them, not only{' '}
          <code>command</code>: <code>creates</code> skips the resource when its path already
          exists, <code>unless</code> skips it when its command exits 0, and <code>only_if</code>{' '}
          runs it only when its command exits 0. a guard that stops a resource reports it{' '}
          <code>unchanged</code>, never <code>skipped</code>: skipped means a <code>require</code>{' '}
          failed or was skipped, so the report&rsquo;s counts say why a resource did nothing.
        </p>
      </>
    ),
  },
  {
    id: 'templating',
    title: 'facts & templating',
    body: (
      <>
        <p>
          every agent reports a set of facts about its host automatically: <code>hostname</code>,{' '}
          <code>fqdn</code>, <code>os</code>, <code>arch</code>, <code>cpus</code>,{' '}
          <code>memory</code>, <code>ip</code> and <code>ips</code> (every non-loopback address,
          comma separated), <code>distro</code>, <code>distro_version</code>, <code>kernel</code>,{' '}
          <code>virtual</code> (the hypervisor or container runtime, or <code>physical</code>),{' '}
          <code>package_manager</code>, and <code>init</code>. on a cloud instance it also reports{' '}
          <code>cloud</code>, <code>instance_id</code>, <code>instance_type</code>,{' '}
          <code>region</code> and <code>availability_zone</code>. the provider is identified from
          local dmi first, so a host that is not in a cloud makes no network request to find out.
        </p>
        <p>
          an agent can also report its patch posture: <code>pending_updates</code>,{' '}
          <code>security_updates</code> and <code>reboot_required</code>. these are off unless the
          agent sets <code>KONFIG_PATCH_FACTS_ENABLED=true</code>, because they are the one fact
          collection that runs the package manager. they come from the package metadata the host
          already has; konfig never refreshes an index to answer a fact. a host whose package
          manager cannot classify security updates omits <code>security_updates</code> instead of
          reporting zero, since &ldquo;none&rdquo; and &ldquo;could not tell&rdquo; are different
          answers. once reported they target like any other fact (
          <code>konfig run converge --fact security_updates!=0</code>).
        </p>
        <p>
          the console&rsquo;s <strong>patch</strong> page shows those facts beside the package
          inventory a <code>query packages</code> collects and the advisories that match it. that
          page, the per-host <strong>packages</strong> tab and <code>konfig vulnerabilities</code>{' '}
          are one feature, off unless the controlplane sets{' '}
          <code>KONFIG_ADVISORIES_ENABLED=true</code>, because turning it on sends the fleet&rsquo;s
          package names and versions to the advisory service (osv.dev, or the mirror named by{' '}
          <code>KONFIG_ADVISORIES_URL</code>). konfig relays advisory data about what hosts say they
          have installed; it is not a scanner. the patch facts work for targeting whether or not
          this is on.
        </p>
        <p>
          operators add custom facts, such as <code>role</code>, <code>env</code> or{' '}
          <code>datacenter</code>, for things konfig cannot know, like a rack position or a licence
          tier. they come from <code>key=value</code> pairs in an <code>/etc/konfig/facts</code>{' '}
          file, the output of executables in <code>/etc/konfig/facts.d/</code>, and the{' '}
          <code>AGENT_FACTS</code> environment variable (comma separated, e.g.{' '}
          <code>AGENT_FACTS=role=web,env=prod</code>), with later sources winning in that order. a
          custom fact cannot use a built-in name, or <code>agent_id</code> or <code>name</code>: it
          is dropped, so a host cannot claim a fact konfig reports itself.
        </p>
        <Callout>
          probed facts are cached for five minutes, so the ten-second heartbeat does not re-probe
          the host every time; <code>KONFIG_FACTS_TTL</code> (a go duration, e.g. <code>30s</code>)
          changes that on a host where something moves faster. the facts file and{' '}
          <code>AGENT_FACTS</code> are re-read on every heartbeat, and the <code>facts.d</code>{' '}
          executables in the background at most every 25 seconds, so a custom fact that changes is
          picked up within about half a minute.
        </Callout>
        <p>
          facts are both the targeting input and the interpolation context. every fact is an hcl
          variable, as are <code>agent_id</code> and <code>name</code>, and the matched{' '}
          <a href="#targeting">value</a> data is available as <code>value.&lt;key&gt;</code>.
          reference them with <code>${'{...}'}</code>; the controlplane resolves them when it
          renders the document for each agent:
        </p>
        <CodeBlock
          code={`file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig on \${hostname} (\${os}/\${arch}), env \${value.env}\\n"
}`}
        />
        <Callout>
          referencing a name that is not set, such as a fact the host does not report or an absent{' '}
          <code>value</code> key, is an error: that profile or module fails to render for the agent
          and is left out of its state, so nothing converges with a blank where a value was meant to
          go. the controlplane logs the failure.
        </Callout>
        <p>
          because <code>${'{...}'}</code> is hcl interpolation, a <strong>literal</strong>{' '}
          <code>${'{'}</code> in file content, such as a shell <code>${'{VAR}'}</code> or a systemd{' '}
          <code>${'{X}'}</code>, must be escaped as <code>$${'{'}</code> (and a literal{' '}
          <code>%{'{'}</code> as <code>%%{'{'}</code>):
        </p>
        <CodeBlock
          code={`file "env" {
  path    = "/etc/profile.d/app.sh"
  content = "export CACHE=$\${XDG_CACHE_HOME}/app"   # literal \${...}, not interpolated
}`}
        />
      </>
    ),
  },
  {
    id: 'targeting',
    title: 'profiles, values & modules',
    body: (
      <>
        <p>
          applying by agent id is a per-machine override. to manage a fleet, target agents by the
          facts they report.
        </p>
        <ul>
          <li>
            <strong>profiles</strong>: a document with a <strong>selector</strong> that matches
            agents by their facts. at converge time the controlplane renders every matching profile
            and merges them from lowest <code>priority</code> to highest, then layers the
            agent&rsquo;s manual <code>apply</code> on top. when two layers declare the same
            resource (a file by its path, anything else by its name), the later layer wins.
          </li>
          <li>
            <strong>values</strong>: org data targeted by a selector like a profile, but carrying a
            key/value <code>data</code> map instead of resources. the data of every matching value
            is merged the same way, higher <code>priority</code> winning a key, and exposed to
            documents as <code>value.&lt;key&gt;</code>, which keeps per-host data out of the config
            itself.
          </li>
          <li>
            <strong>modules</strong>: reusable, parameterised documents. a profile <em>includes</em>{' '}
            a module with <code>args</code>; the module renders with the agent&rsquo;s facts,{' '}
            <code>value</code>, and a <code>params.&lt;name&gt;</code> map, before the
            profile&rsquo;s own document, so the profile can override what the module declares.
          </li>
        </ul>
        <p>
          a selector is a list of <code>requirement</code> blocks that must all hold (no
          requirements targets every agent). the operators are <code>equals</code>,{' '}
          <code>not_equals</code>, <code>matches</code> (a glob such as <code>web-*</code>),{' '}
          <code>in</code> (with a <code>values</code> list), and <code>exists</code>. every operator
          except <code>not_equals</code> fails on a host that does not report the fact;{' '}
          <code>not_equals</code> matches it.
        </p>
        <CodeBlock
          code={`requirement {
  fact     = "role"
  operator = "equals"
  value    = "web"
}

requirement {
  fact     = "env"
  operator = "in"
  values   = ["staging", "prod"]
}`}
        />
        <Callout>
          profiles, values, modules, the file store, and git sources are all{' '}
          <strong>org-scoped</strong> and available only when authentication is enabled. an agent
          joins an organisation by enrolling with that org&rsquo;s{' '}
          <strong>agent enrolment token</strong> (set as the agent&rsquo;s <code>AGENT_TOKEN</code>
          ), shown on the organisation page.
        </Callout>
      </>
    ),
  },
  {
    id: 'secrets',
    title: 'secrets',
    body: (
      <>
        <p>
          a secret is a <strong>sealed value</strong>. <code>konfig seal</code> encrypts a string to
          the org&rsquo;s public key and prints an <code>ENC[...]</code> token that is safe to
          commit. put that token in a <code>value</code>&rsquo;s <code>data</code> map like any
          other datum; there is no separate secret type.
        </p>
        <CodeBlock
          language="bash"
          code={`printf '%s' 's3cr3t' | konfig seal     # from stdin, which keeps it out of shell history
konfig seal --value 's3cr3t'           # or as a flag`}
        />
        <CodeBlock
          code={`value "db-credentials" {
  priority = 10
  requirement {
    fact     = "env"
    operator = "equals"
    value    = "prod"
  }
  data = {
    db_host     = "db.internal"
    db_password = "ENC[BASE64_SEALED_BOX...]"
  }
}`}
        />
        <p>
          only the controlplane can open an <code>ENC[...]</code> token, and only while rendering
          the desired state it dispatches to a matching agent. the plaintext reaches the agent,
          never the browser or a plan, and is scrubbed from the results, errors and reports that
          agent&rsquo;s tasks send back.
        </p>
        <p>
          secrets that already live somewhere else do not have to be sealed again. a{' '}
          <code>value</code> datum can instead reference the controlplane&rsquo;s own environment or
          filesystem (a file&rsquo;s trailing newlines are trimmed). these are resolved at the same
          point as a sealed token and scrubbed the same way:
        </p>
        <CodeBlock
          code={`value "app-secrets" {
  data = {
    db_password = "env://APP_DB_PASSWORD"        # from the controlplane's environment
    api_key     = "file:///run/secrets/api_key"  # from a mounted secret file
  }
}`}
        />
        <Callout icon={ShieldCheckIcon} variant="security">
          opening sealed values requires the controlplane to run with <code>KONFIG_MASTER_KEY</code>{' '}
          (base64, 32 bytes), which encrypts each org&rsquo;s sealing key at rest. without it,{' '}
          <code>ENC[...]</code> tokens are never opened and reach the agent as the literal token.{' '}
          <code>env://</code> and <code>file://</code> do not need it.
        </Callout>
        <Callout icon={ShieldCheckIcon} variant="security">
          <code>env://</code> and <code>file://</code> are closed until an operator opens them: a{' '}
          <a href="#config-repo">config repo</a> is untrusted input, so left open they would read
          anything the controlplane can. <code>SECRETS_ENV_ALLOW</code> is a comma-separated list of
          the variables a value may read (a trailing <code>*</code> makes an entry a prefix, as in{' '}
          <code>APP_*</code>), and <code>SECRETS_FILE_ROOT</code> is the one directory{' '}
          <code>file://</code> may read inside, checked after symlinks are resolved. konfig&rsquo;s
          own secrets, such as the master key, the jwt signing token and the github app key, are
          refused even when the allow-list matches. a reference or token that cannot be resolved is
          left in place, logged and audited; it never becomes a quiet blank.
        </Callout>
      </>
    ),
  },
  {
    id: 'config-repo',
    title: 'the config repo',
    body: (
      <>
        <p>
          profiles, values, modules, and the automation below are declared as code in a git
          repository and synced to an org. a repo has two parts: a <code>konfig.hcl</code>{' '}
          <strong>manifest</strong> at the root, and a <code>files/</code> directory of artifacts
          for the <a href="#file-store">file store</a>.
        </p>
        <CodeBlock
          language="bash"
          code={`config-repo/
  konfig.hcl          # profiles, values, modules, reactors, orchestrations, schedules, ssh_hosts
  profiles/web.hcl    # a profile's resource document
  modules/nginx.hcl   # a module's resource document
  files/traefik.yml   # an artifact, referenced as konfig://traefik.yml`}
        />
        <p>
          the manifest declares seven block types: <code>profile</code>, <code>value</code>,{' '}
          <code>module</code>, <code>reactor</code>, <code>orchestration</code>,{' '}
          <code>schedule</code>, and <code>ssh_host</code>. a <code>profile</code> or{' '}
          <code>module</code> points at its resource document by a path relative to the repo root;
          that file is the hcl rendered for each matching agent.
        </p>
        <CodeBlock
          code={`module "nginx" {
  document = "modules/nginx.hcl"
  parameter "port" { default = "80" }
  parameter "server_name" {}
}

profile "web-servers" {
  document = "profiles/web.hcl"
  priority = 100
  requirement {
    fact     = "role"
    operator = "equals"
    value    = "web"
  }
  include "nginx" {
    args = { port = "443", server_name = "example.com" }
  }
}`}
        />
        <Callout>
          a <code>parameter</code> with a <code>default</code> is optional;{' '}
          <code>default = ""</code> counts, and means empty unless an include passes a value. a
          parameter with no default is <strong>required</strong>, but an include that omits it does
          not fail at converge: it renders as an empty string on the host.{' '}
          <code>konfig validate</code> and the profile page both flag it for that reason.
        </Callout>
        <Callout>
          <strong>the format is additive-only</strong>. a repository that parses against one konfig
          release parses against every later release before the next major: block types and
          attributes are added, never removed or renamed, and an optional attribute never becomes
          required, so upgrading konfig never means migrating the config repo. a test compares the
          hcl structs against a committed snapshot and fails the build on any removal or rename.
        </Callout>
        <CodeBlock
          language="bash"
          code={`konfig git-source set https://github.com/acme/config.git main
konfig git-source sync        # trigger now, or wait for the two-minute poll
konfig git-source             # status: last sha, last sync, last error`}
        />
        <p>
          a self-hosted controlplane can be pointed at its repo from the environment instead:{' '}
          <code>GIT_SOURCE_URL</code> and <code>GIT_SOURCE_BRANCH</code> (default <code>main</code>)
          set the git source of every org, and put it back on each poll if it is changed by hand.
        </p>
        <Callout>
          sync is <strong>authoritative</strong>: it upserts what the manifest declares and{' '}
          <strong>prunes</strong> anything it no longer declares, the artifacts under{' '}
          <code>files/</code> included. the manifest is parsed before anything is written, so a
          broken repo leaves the org as it was and the error shows in the status. a sync that
          changed something converges the org&rsquo;s online agents straight away, unless the
          controlplane sets <code>CONVERGE_ON_SYNC=false</code>, in which case the next drift check
          applies it. a repo with no <code>konfig.hcl</code> syncs its <code>files/</code> only and
          leaves the org&rsquo;s profiles, values and modules alone.
        </Callout>
        <p>
          to sync on push instead of waiting for the poll, add a push webhook on the forge pointed
          at <code>&lt;controlplane&gt;/git-source/webhook/&lt;webhook_secret&gt;</code>, using the{' '}
          <code>webhook_secret</code> that <code>konfig git-source</code> prints. the secret in the
          path is the only credential, so the forge needs no account on konfig; treat the url as a
          password.
        </p>
        <p>
          two commands check a repo locally, with no controlplane, so they can run in ci on config
          pull requests. <code>konfig validate -d .</code> parses the manifest and every document,
          resolves <code>include</code> and <code>konfig://</code> references, and fails on problems
          such as duplicate names, bad cron expressions or dangling references.{' '}
          <code>konfig fmt</code> rewrites the same tree as canonical hcl:
        </p>
        <CodeBlock
          language="bash"
          code={`konfig validate -d .
konfig fmt -d . -check      # ci: write nothing, name what needs formatting, exit non-zero
konfig fmt -d . -diff       # show what would change
konfig fmt -d .             # write it`}
        />
      </>
    ),
  },
  {
    id: 'file-store',
    title: 'file store',
    body: (
      <>
        <p>
          instead of pasting a file&rsquo;s body into a <code>file</code> resource, put it in the
          org&rsquo;s <strong>file store</strong> and reference it by name with{' '}
          <code>source = "konfig://&lt;name&gt;"</code>:
        </p>
        <CodeBlock
          code={`file "traefik_config" {
  path   = "/etc/traefik/traefik.yml"
  source = "konfig://traefik.yml"       # content comes from the store
}`}
        />
        <p>
          artifacts get into the store one of two ways. with a{' '}
          <a href="#config-repo">config repo</a>, every file under its <code>files/</code> directory
          is synced, named by its path relative to <code>files/</code> (
          <code>files/nginx/site.conf</code> is <code>konfig://nginx/site.conf</code>), and the
          store is then read-only: uploads and deletes are refused, because the next sync would undo
          them. without a git source, a manager uploads with{' '}
          <code>konfig files put &lt;name&gt; -f &lt;path&gt;</code>. a single artifact is capped at
          10 MiB, and a repo&rsquo;s <code>files/</code> at 100 MiB in total; symlinks under{' '}
          <code>files/</code> are skipped.
        </p>
        <p>
          a source is dispatched to the agent as a content <strong>hash</strong>, not the bytes. the
          agent fetches the content over its existing nats connection, verifies the sha256, and
          caches it, so an unchanged converge transfers nothing. a source naming an artifact that
          does not exist is dropped from the agent&rsquo;s state and logged on the controlplane;{' '}
          <code>konfig validate</code> catches it before it merges.
        </p>
        <p>
          sourced files are written <strong>verbatim</strong> by default. add{' '}
          <code>render = true</code> to template the content first: the controlplane renders it as a
          go template with the agent&rsquo;s facts, <code>agent_id</code>, <code>name</code> and{' '}
          <code>value</code>, then sends the result inline. tags look like{' '}
          <code>{'{{ .hostname }}'}</code>, so they never clash with a literal shell{' '}
          <code>${'{VAR}'}</code> in the file. an unknown name is an error, never a blank: the file
          is left out of that converge and the failure is logged.
        </p>
        <CodeBlock
          code={`file "motd" {
  path   = "/etc/motd"
  source = "konfig://motd.tmpl"
  render = true                    # template before writing
}

# files/motd.tmpl
welcome to {{ .hostname }} ({{ .os }}/{{ .arch }}), env {{ .value.env }}`}
        />
      </>
    ),
  },
  {
    id: 'github-app',
    title: 'private repositories (github app)',
    body: (
      <>
        <p>
          a public repo clones anonymously; a <strong>private</strong> repo needs credentials. the
          controlplane authenticates as a <strong>github app</strong>: it signs a short-lived jwt
          with the app key, exchanges it for an installation token limited to the repos the
          installation was granted, and clones with that. the token lasts about an hour, is cached
          in memory until shortly before it expires, and is never written to the database. set the
          app up once:
        </p>
        <ul>
          <li>
            <strong>create the app</strong> at github → settings → developer settings → github apps
            → new github app. set the <strong>homepage url</strong> to your controlplane.
          </li>
          <li>
            set the <strong>setup url</strong> (under "post installation") to{' '}
            <code>&lt;controlplane&gt;/git-source/github/setup</code> and tick{' '}
            <strong>redirect on update</strong>. leave the callback url empty and untick{' '}
            <strong>webhook: active</strong>; konfig uses installation tokens, not user auth.
          </li>
          <li>
            under <strong>repository permissions</strong>, grant{' '}
            <strong>contents: read-only</strong>, which is all a clone needs (github adds{' '}
            <strong>metadata: read-only</strong> itself).
          </li>
          <li>
            <strong>generate a private key</strong> and download the <code>.pem</code>.
          </li>
        </ul>
        <p>configure the controlplane with the app id and the key:</p>
        <CodeBlock
          language="bash"
          code={`GITHUB_APP_ID=123456
GITHUB_APP_PRIVATE_KEY="$(cat acme-konfig.private-key.pem)"`}
        />
        <p>
          then, as a manager on the source page: point the git source at your private repo first,
          click <strong>connect a github app</strong>, and install the app on the account that owns
          the repo, granting it that repo. github sends you back to konfig, which checks that the
          installation can read the repo before saving it; every sync clones with it from then on. a
          controlplane configured with <code>GIT_SOURCE_URL</code> can skip the click by setting{' '}
          <code>GIT_SOURCE_INSTALLATION_ID</code> to the installation&rsquo;s id.
        </p>
        <Callout>
          this app is separate from the github login used to sign in to konfig. it only gives the
          controlplane read access to clone.
        </Callout>
      </>
    ),
  },
  {
    id: 'events',
    title: 'events & reactors',
    body: (
      <>
        <p>
          the fleet emits <strong>events</strong>, each a <code>category</code> and a name. the set
          is closed, and <code>konfig validate</code> refuses a reactor that matches an event
          nothing emits:
        </p>
        <CodeBlock
          language="text"
          code={`agent          registered · online · offline · deregistered
beacon         agent_booted · file_changed · service_up · service_down · disk_high
job            returned          one agent's result within a fleet run
state          result            a converge result
config         synced · sync_failed
orchestration  started · step · completed
schedule       fired · failed
reactor        fired
inventory      collected`}
        />
        <p>
          a <code>beacon</code> resource watches one local condition and emits an event when it{' '}
          <em>changes</em>, not on every poll. a change has to hold for two polls in a row before it
          counts, so a flapping service stays quiet. a disk beacon fires once usage reaches the
          threshold and re-arms only after usage drops five points below it. every agent also emits{' '}
          <code>agent_booted</code> once when it starts.
        </p>
        <CodeBlock
          code={`beacon "root_disk" {
  type        = "disk"     # file (path) · service (service) · disk (mount_point, threshold)
  mount_point = "/"
  threshold   = 85         # disk_high once usage reaches 85%
  interval    = 60         # seconds between polls; default 10
}`}
        />
        <p>
          tail the live stream with <code>konfig events</code>. a <strong>reactor</strong> turns an
          event into an action. it is declared in <a href="#config-repo">the manifest</a> and
          matches on <code>category</code> and <code>event</code>: leave <code>category</code> empty
          to match every event, or <code>event</code> empty to match every event in the category.
          the action is <code>converge</code> (re-apply the agent's desired state), <code>run</code>{' '}
          (a fleet <code>function</code> with <code>args</code>), or <code>webhook</code> (post the
          event json to <code>webhook_url</code>, signed with <code>REACTOR_WEBHOOK_SECRET</code>{' '}
          when that is set). <code>converge</code> and <code>run</code> act on the agent the event
          names, so an event without one, such as <code>config.synced</code>, can only drive a
          webhook. each reactor fires at most once every five seconds per agent.
        </p>
        <CodeBlock
          code={`reactor "restart-nginx-when-down" {
  category = "beacon"
  event    = "service_down"
  action   = "run"
  function = "service"
  args     = { name = "nginx", ensure = "running" }
}`}
        />
        <h3>consuming the stream yourself</h3>
        <p>
          konfig has no returner plugin system, on purpose. you point a consumer at the event bus
          instead, so shipping results into elasticsearch, paging on a failed converge or keeping
          your own audit trail is a subscription, not an in-tree plugin and an agent redeploy. every
          event is published on nats as{' '}
          <code>events.&lt;org&gt;.&lt;category&gt;.&lt;name&gt;</code>, so the subject is the
          filter:
        </p>
        <CodeBlock
          language="text"
          code={`events.>                        every event, every organisation
events.<org-uuid>.>             one organisation
events.*.beacon.>               every beacon firing
events.*.state.result           every converge result
events.*.config.sync_failed     the one an on-call channel wants`}
        />
        <p>
          a runnable consumer lives at <code>examples/event-consumer</code>, with the connection
          handling already done (unlimited reconnects, jittered backoff, ack after the work rather
          than before). <code>-org</code> scopes it to one organisation, which a multi-tenant
          deployment wants instead of <code>events.&gt;</code>; <code>-subject</code> overrides that
          with any subject; and <code>-durable</code> makes it a jetstream consumer that resumes
          where it stopped:
        </p>
        <CodeBlock
          language="bash"
          code={`go run ./examples/event-consumer -org <org-uuid> -durable my-sink
go run ./examples/event-consumer -subject 'events.*.state.result'`}
        />
        <p>
          it authenticates as the <strong>controlplane</strong> nats user (
          <code>NATS_CONTROLPLANE_PASSWORD</code>, which <code>make env</code> writes into{' '}
          <code>.env</code>), because the agent credential is not allowed to read the event stream
          at all. nats refuses a subscription asynchronously, so the wrong credential looks like a
          healthy consumer that receives nothing. <code>examples/event-consumer/README.md</code>{' '}
          covers that, and the read-only bus user a real consumer should get instead of the
          controlplane's.
        </p>
        <Callout>
          the stream is <strong>bounded and in memory</strong>: 10,000 messages or 24 hours,
          whichever comes first, and restarting the nats server empties it. a durable consumer
          resumes where it stopped, but one that was down longer than that has missed events. that
          is the right trade for a notification stream and the wrong one for a ledger: if you need a
          record of every change, the <a href="#access">audit log</a> in postgres is the durable
          one. the controlplane also <strong>drops events rather than queueing them</strong> once
          its publish queue (4,096 events) is full, because backpressure on notifications must never
          become backpressure on the fleet's ingest. <code>konfig_events_dropped_total</code> counts
          them.
        </Callout>
      </>
    ),
  },
  {
    id: 'orchestrations',
    title: 'orchestrations & schedules',
    body: (
      <>
        <p>
          an <strong>orchestration</strong> is an ordered, multi-agent runbook. steps run one at a
          time, in the order declared. each <code>step</code> sends a fleet <code>function</code> to
          the agents its <code>requirement</code> blocks match, optionally in rolling{' '}
          <code>batch</code>es, and <code>require</code> holds it until the named steps have
          succeeded:
        </p>
        <CodeBlock
          code={`orchestration "rolling-deploy" {
  step "migrate-db" {
    function = "command"
    args     = { command = "/opt/app/migrate.sh" }
    requirement {
      fact     = "role"
      operator = "equals"
      value    = "db"
    }
  }
  step "converge-web" {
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
          a step can also <strong>wait</strong> for the hosts it just touched to be well again
          before the next batch goes out. pacing a dispatch is not the same as protecting a service:
          a wave told to reboot answers its task and <em>then</em> goes away, so a rollout that only
          counts answers will take down the next slice of the same service before the first has come
          back. <code>for = &quot;online&quot;</code> waits for each agent to be heard from again
          after the wave; <code>for = &quot;converged&quot;</code> also waits for a converge that
          finished after the wave with nothing failed. a wave that is not healthy inside{' '}
          <code>timeout</code> (default 15 minutes) fails the step.
        </p>
        <CodeBlock
          code={`orchestration "monthly-patch" {
  step "upgrade" {
    function = "command"
    args     = { command = "apt-get update && apt-get -y upgrade" }
    batch    = "25%"
    wait {
      for     = "converged"
      timeout = "20m"
    }
  }
  step "reboot" {
    function = "reboot"
    args     = { required = "true" }   # only the hosts that say they need one
    require  = ["upgrade"]
    batch    = "25%"
    wait {
      for     = "converged"           # back online and converged with nothing failed
      timeout = "20m"
    }
  }
}`}
        />
        <p>
          <code>required = &quot;true&quot;</code> asks each host at that moment instead of reading
          the <code>reboot_required</code> fact, which is cached for an hour: too stale for a
          decision taken seconds after an upgrade. <code>konfig jobs cancel &lt;id&gt;</code> stops
          a rolling run between waves, including while it waits on a gate.
        </p>
        <p>
          a failed step stops the run unless it sets <code>continue_on_failure</code>; even then,
          steps that <code>require</code> it are skipped. run an orchestration on demand with{' '}
          <code>konfig orchestrations run &lt;name&gt;</code>. a <strong>schedule</strong> fires on
          a five-field cron expression, in the controlplane's local time zone (utc unless{' '}
          <code>TZ</code> is set). it runs either a fleet <code>function</code> (with optional{' '}
          <code>args</code> and <code>batch</code>) against the agents its requirements match, or a
          named <code>orchestration</code>, never both:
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
  },
  {
    id: 'ssh-hosts',
    title: 'ssh hosts',
    body: (
      <>
        <p>
          a host with no installed agent can still be managed over <strong>ssh</strong>. declare an{' '}
          <code>ssh_host</code> in <a href="#config-repo">the manifest</a> with an address and{' '}
          <code>facts</code>, and the same selectors, profiles and values target it like any agent.
          the facts the host reports about itself are merged over the declared ones on each
          connection. every fleet function reaches it: <code>ping</code> and <code>command</code>{' '}
          need nothing on the host, and <code>converge</code>, <code>package</code>,{' '}
          <code>service</code>, <code>file</code>, <code>query</code> and <code>reboot</code> copy
          the agent binary to <code>/opt/konfig</code> and run it there as an applier. it is the
          same code an agent runs, so the two transports cannot disagree about what a function
          means. that also means the ssh user must be root or equivalent:
        </p>
        <CodeBlock
          code={`ssh_host "legacy-db-01" {
  address = "10.0.5.12"
  user    = "admin"       # default root
  port    = 22            # default 22
  facts   = { role = "db", env = "prod" }
}`}
        />
        <p>
          agentless hosts converge on their own, like agents: the drift check (every five minutes by
          default) sweeps them, and a git sync that changed anything converges them straight away.
          one difference comes from the transport: after a sync an agent gets a{' '}
          <strong>partial</strong> converge, because the controlplane remembers the state it last
          sent that agent and sends only what moved. it keeps no such record for an ssh host, which
          receives its whole rendered state. the applier's check-then-apply keeps that cheap: the
          connection is the expensive part, and a host already in its desired state reports
          unchanged and writes nothing.
        </p>
        <Callout icon={ShieldCheckIcon} variant="security">
          ssh dispatch needs the controlplane to hold <code>KONFIG_SSH_KEY</code> (the path to its
          private key) and <code>KONFIG_SSH_KNOWN_HOSTS</code> (the known_hosts file host keys are
          verified against). without both, nothing is dispatched over ssh, and the drift sweep skips
          ssh hosts instead of logging failures nobody can act on. every function that runs the
          applier also needs <code>KONFIG_APPLIER_BINARY</code>: the path to an agent binary built
          for the hosts' os and architecture. without it, ssh hosts sit out those functions and the
          drift sweep, while <code>ping</code> and <code>command</code> still run.
        </Callout>
      </>
    ),
  },
  {
    id: 'deployment',
    title: 'running & modes',
    body: (
      <>
        <p>
          the controlplane needs postgres and nats. <code>DATABASE_URL</code> is mandatory, and
          startup fails with one line when it is unset: there is no in-memory mode. it also refuses
          to start without <code>JWT_SIGNING_TOKEN</code>, the key session tokens are signed with
          (32 bytes or more, or it warns). <code>NATS_URL</code> defaults to{' '}
          <code>nats://localhost:4222</code> and <code>PORT</code> to <code>8080</code>.{' '}
          <code>compose.yaml</code> brings up postgres and nats for development, and{' '}
          <code>make env</code> generates the secrets it reads.
        </p>
        <p>
          an agent needs only an outbound <code>NATS_URL</code> and, to join an organisation, that
          org's enrolment token as <code>AGENT_TOKEN</code> (the controlplane's global{' '}
          <code>AGENT_TOKEN</code> admits it without an organisation). the token is used{' '}
          <a href="#access">once</a>: the agent keeps its own identity under{' '}
          <code>KONFIG_STATE_DIR</code> (<code>/etc/konfig</code> by default) and presents that
          afterwards. add custom facts with <code>AGENT_FACTS</code>. the bus has two users,{' '}
          <code>controlplane</code> and <code>agent</code>, each with its own password (see{' '}
          <code>packaging/nats/nats.conf</code>):
        </p>
        <CodeBlock
          language="bash"
          code={`# controlplane
PORT=10720 NATS_URL=nats://controlplane:<password>@nats:4222 \\
  DATABASE_URL=postgres://... JWT_SIGNING_TOKEN=<32+ random bytes> ./controlplane

# agent
NATS_URL=nats://agent:<password>@nats:4222 AGENT_TOKEN=<org-token> \\
  AGENT_FACTS=role=web,env=prod ./agent`}
        />
        <p>
          to provision a host, pass the same three variables to <code>install.sh</code> with a{' '}
          <code>KONFIG_</code> prefix. it picks the binary for the host's os and architecture,
          verifies it against the release's <code>SHA256SUMS</code>, writes{' '}
          <code>/etc/konfig/agent.env</code> at <code>0600</code> (an existing one is kept unless{' '}
          <code>KONFIG_FORCE=1</code>) and installs a systemd unit, or prints how to start the agent
          on a host without systemd. <code>KONFIG_VERSION</code> pins a release instead of taking
          the newest:
        </p>
        <CodeBlock
          language="conf"
          code={`#cloud-config
packages: [curl, ca-certificates]

runcmd:
  - |
    curl -fsSL https://raw.githubusercontent.com/kontrolplane/konfig/main/install.sh | \\
      KONFIG_VERSION='v0.1.0' \\
      KONFIG_NATS_URL='nats://agent:<password>@nats.example.com:4222' \\
      KONFIG_AGENT_TOKEN='<org-enrolment-token>' \\
      KONFIG_AGENT_FACTS='role=web,environment=production' \\
      sh`}
        />
        <p>
          two things bite when this is baked into an image.{' '}
          <strong>the enrolment token ends up in cloud metadata</strong>, which is readable by
          anything running on the instance, so fetch it from the provider's secret store in{' '}
          <code>runcmd</code> rather than writing it into user-data. and{' '}
          <strong>
            do not capture <code>/etc/konfig</code> in the image
          </strong>
          : the agent generates its keypair there on first boot, so a snapshot taken afterwards
          gives every clone the same private key. konfig does not refuse that - each clone has its
          own agent id, so each enrols normally - but they then share one identity, and revoking any
          one of them leaves the rest holding its key. the controlplane says so when it happens, in
          the log, the audit trail and <code>konfig_agent_shared_keys_total</code>. snapshot before
          the agent's first run, or clear <code>agent.key</code> and <code>agent.credential</code>{' '}
          in the image cleanup step.
        </p>
        <p>a few knobs tune how the controlplane behaves over time:</p>
        <ul>
          <li>
            <strong>DRIFT_INTERVAL</strong>: seconds between drift checks, the sweep that re-applies
            desired state to every online agent and every ssh host. defaults to 300; <code>0</code>{' '}
            turns it off, which leaves converges to git sync, reactors and schedules, so
            self-healing only happens when one of those fires. anything above zero but under 30 is
            raised to 30: the sweep dispatches to the whole fleet each pass, so a value in single
            seconds is a self-inflicted load spike, not faster healing.
          </li>
          <li>
            <strong>DRIFT_WORKERS</strong>: how many converges the drift sweep runs at once,
            defaulting to 16. the sweep paces itself across the interval, so raise this when{' '}
            <code>konfig_drift_sweep_overruns_total</code> starts climbing. that means the fleet has
            outgrown the pacing, and this is the one lever that buys throughput without giving up
            detection latency the way a longer interval does. the converges draw on the same
            database pool as heartbeat ingest, so raise <code>DATABASE_MAX_CONNS</code> (default 25)
            alongside it.
          </li>
          <li>
            <strong>CONVERGE_ON_SYNC</strong>: <code>false</code> stops a{' '}
            <a href="#config-repo">git sync</a> that changed something from converging the
            organisation's hosts straight away; the next drift check rolls the change out instead.
          </li>
          <li>
            <strong>RETENTION_DAYS</strong>: prunes task, job, orchestration-run and audit history
            older than that many days, on an hourly sweep. unset keeps everything; desired state and
            config objects are never pruned.
          </li>
          <li>
            <strong>LOG_LEVEL</strong>: <code>debug</code>, <code>info</code> (the default),{' '}
            <code>warn</code> or <code>error</code>.
          </li>
          <li>
            <strong>JWT_TOKEN_EXPIRY</strong>: how many hours a session token stays valid, default
            72.
          </li>
        </ul>
        <p>four endpoints are public, as health checks have to be:</p>
        <ul>
          <li>
            <code>/health</code> is liveness: it answers 200 whenever the process is serving and
            checks nothing else, so a controlplane whose database is briefly away is waited for, not
            restarted into the same outage.
          </li>
          <li>
            <code>/readyz</code> is readiness: 200 and <code>ready</code> when the nats connection
            is up and postgres answers a ping within two seconds, otherwise 503 with what is wrong (
            <code>message bus disconnected</code>, <code>database unreachable</code>). point a load
            balancer or kubelet readiness probe here.
          </li>
          <li>
            <code>/version</code>: the build a controlplane is running, as json, for spotting
            version skew mid-rollout.
          </li>
          <li>
            <code>/metrics</code>: prometheus text, listed below.
          </li>
        </ul>
        <p>
          metrics are fleet-wide counts only, never per-organisation data: no organisation id, no
          repo url, no agent id, no resource name. the full set, grouped by area:
        </p>
        <ul>
          <li>
            <strong>process</strong>: <code>konfig_up</code>, <code>konfig_build_info</code>{' '}
            (version, commit and go version as labels), <code>konfig_agents</code> by status,{' '}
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
            <code>konfig_agent_shared_keys_total</code>, <code>konfig_tasks_dispatched_total</code>{' '}
            by type, <code>konfig_task_dispatch_failures_total</code>,{' '}
            <code>konfig_task_timeouts_total</code>, <code>konfig_jobs_total</code> and{' '}
            <code>konfig_job_targets_total</code> by function, <code>konfig_converges_total</code>{' '}
            by result, <code>konfig_converge_resources_total</code> by outcome,{' '}
            <code>konfig_converge_duration_seconds</code>,{' '}
            <code>konfig_resource_duration_seconds</code> by resource kind (which is what answers
            "why is a converge slow": a <code>file</code> check costs nothing next to a{' '}
            <code>package</code> or a <code>service</code>, and the histogram shows it),{' '}
            <code>konfig_nats_connected</code>, <code>konfig_nats_reconnects_total</code>.
          </li>
          <li>
            <strong>sweeps &amp; git</strong>: <code>konfig_drift_sweeps_total</code>,{' '}
            <code>konfig_drift_sweep_agents</code>, <code>konfig_drift_sweep_duration_seconds</code>{' '}
            (a sweep is paced across the drift interval by design, so a long one is not a slow one,
            and the duration cannot tell you the fleet has outgrown the pacing;{' '}
            <code>konfig_drift_sweep_overruns_total</code> can, because it counts the sweeps that
            did not finish inside the interval. <code>konfig_drift_interval_seconds</code> is
            published so an alert on overruns need not hardcode the interval),{' '}
            <code>konfig_git_syncs_total</code> by outcome, <code>konfig_git_sources</code>,{' '}
            <code>konfig_git_sources_failing</code>, <code>konfig_git_sync_age_seconds</code>.
          </li>
          <li>
            <strong>the autonomous loop</strong>: <code>konfig_events_total</code> by category,{' '}
            <code>konfig_events_dropped_total</code> (a dropped event is a reactor that never fires,
            so the fleet stops acting on itself under exactly the load where that matters most), and{' '}
            <code>konfig_reactor_fires_total</code> by outcome: <code>fired</code>,{' '}
            <code>cooldown</code> (suppressed) or <code>failed</code>. without these, a reactor that
            has quietly stopped firing looks the same as one firing in a loop.
          </li>
        </ul>
        <p>
          three of them answer "is konfig healthy" on their own and are worth alerting on before
          anything else: <code>konfig_git_sync_age_seconds</code> climbing means the fleet is
          converging on a stale commit, <code>konfig_task_dispatch_failures_total</code> rising
          means work is not reaching hosts, and <code>konfig_nats_connected</code> at 0 means none
          of it is. <code>examples/grafana/</code> ships a starter dashboard and alert rules for
          those three and a few more (readiness, dropped events, failing reactors and converges).
        </p>
        <Callout icon={ShieldCheckIcon} variant="security">
          the agent converges with the privileges it runs as, and credentials cross the network:
          terminate tls in front of the controlplane and secure the nats connection in production.
          treat the enrolment token as an access boundary, not a sandbox.
        </Callout>
      </>
    ),
  },
  {
    id: 'access',
    title: 'organisation & access',
    body: (
      <>
        <p>
          everything (agents, profiles, values, modules, the file store, the git source and secrets)
          belongs to an <strong>organisation</strong>, and every route apart from sign-in and the{' '}
          <a href="#deployment">public endpoints</a> needs a session. sign in with github when the
          deployment sets <code>GITHUB_CLIENT_ID</code> and <code>GITHUB_CLIENT_SECRET</code>, or
          with a username and password when it sets <code>BASIC_AUTH_USER</code> and{' '}
          <code>BASIC_AUTH_PASSWORD</code>. the login page offers only the methods that are
          configured.
        </p>
        <p>
          each member holds a <strong>role</strong>. <code>owner</code> and <code>admin</code> are{' '}
          <strong>managers</strong>: they invite people, manage teams and change roles, and only
          they can change the fleet (run, apply, converge, start an orchestration, edit the git
          source or the file store) or read the audit log. <code>member</code> is everyone else.
          only an owner may grant or take away the owner role, and the last owner cannot be demoted
          or removed, so an org is never left without one.
        </p>
        <p>
          invite from <strong>access → users</strong> with the role the person should land on. the
          invite is a link carrying a token; accepting it joins that organisation.{' '}
          <strong>teams</strong> group members and agents (attach an agent to a team from its
          settings tab), so a large fleet can be sorted by who looks after what.
        </p>
        <Callout>
          konfig sends no email, and will not: the link is the invitation and you hand it over
          yourself. smtp would be a dependency, a deliverability problem and a second thing to run,
          all to save one paste, and on a deployment that cannot reach the public internet
          invitations would silently stop arriving. the link is a <strong>credential</strong>, so
          treat it as one: it works <strong>once</strong>, expires after <strong>seven days</strong>
          , and revoking it from the same page stops it immediately. pending invitations stay listed
          with their link, so closing the tab does not lose it.
        </Callout>
        <Callout>teams are organisation, not permission: a role is what gates writes.</Callout>
        <p>
          an agent joins with that org's <strong>agent token</strong>, shown on the organisation
          page (or by <code>konfig agent-token</code>), and that token is a{' '}
          <strong>bootstrap credential only</strong>. on first boot an agent generates a keypair,
          exchanges the token once for a credential of its own, and uses that from then on. the org
          token cannot act as an agent that has already enrolled, so holding it does not let anyone
          claim a host in the fleet and be sent its rendered state. revoking one agent (
          <code>konfig enrolments revoke &lt;agent&gt;</code>) leaves the rest untouched, where
          rotating a shared token would mean redeploying the fleet.
        </p>
        <CodeBlock
          language="bash"
          code={`konfig enrolments                  # who has enrolled
konfig enrolments pending          # waiting for approval
konfig enrolments approve web-01
konfig enrolments revoke web-01    # the host must enrol again`}
        />
        <Callout icon={ShieldCheckIcon} variant="security">
          an agent id already enrolled with a <strong>different</strong> key is refused. that is
          either a second host claiming the identity or one that lost its key, and the controlplane
          cannot tell the two apart, so it takes a deliberate revoke. an agent presenting the{' '}
          <strong>same</strong> key gets a fresh credential, so a rebuilt host that kept its key
          recovers on its own. set <code>AGENT_ACCEPTANCE=manual</code> to hold new agents for
          approval instead of enrolling them as soon as they present the token.
        </Callout>
        <p>
          every write path is recorded in an append-only <strong>audit log</strong>: a converge, an
          apply, a fleet run, a git-source change, an orchestration, a secret reveal. an entry names
          the actor and its kind, since most fleet work is not a person clicking something (a{' '}
          <a href="#orchestrations">schedule</a> fires on cron, a <a href="#events">reactor</a>{' '}
          answers a beacon, a forge webhook starts a sync), the target it touched, and whether the
          attempt succeeded, failed, or was <strong>denied</strong>. read it under{' '}
          <strong>access &rsaquo; audit</strong> in the console, with <code>konfig audit</code>, or
          at <code>GET /audit</code>, filtered by action, actor and start time. it is manager-only,
          and read-only by construction: no route edits or deletes an entry.
        </p>
        <Callout icon={ShieldCheckIcon} variant="security">
          an entry carries structured context (a selector, a job id, a target count) and never the
          arguments themselves: a command line or a rendered value can hold a secret, and every
          manager in the organisation can read this log. entries are pruned by{' '}
          <code>RETENTION_DAYS</code>; ship them elsewhere if you need a longer horizon.
        </Callout>
      </>
    ),
  },
  {
    id: 'statuses',
    title: 'agent status',
    body: (
      <>
        <p>
          each agent has one status, shown on the agents list and detail pages. the controlplane
          derives it from heartbeats, which an agent sends every 10 to 13 seconds:
        </p>
        <dl className="space-y-2.5">
          <StatusRow status="online">
            heard from within the last three heartbeats (about 40 seconds). only online agents are
            converged by the drift check and after a git sync.
          </StatusRow>
          <StatusRow status="offline">
            no heartbeat for about 40 seconds. the next heartbeat brings it back online and triggers
            a converge.
          </StatusRow>
          <StatusRow status="unreachable">
            defined in the api and counted in <code>konfig_agents</code>, but the controlplane does
            not set it today: an agent that stops answering goes straight to offline.
          </StatusRow>
        </dl>
        <p>
          each transition is also an event (<code>agent.online</code>, <code>agent.offline</code>),
          so a <a href="#events">reactor</a> or a stream consumer can act on it.
        </p>
        <Callout icon={ShieldCheckIcon} variant="security">
          desired state is persisted server-side, so an agent that drops offline re-converges to the
          same state as soon as it reconnects: no re-apply needed.
        </Callout>
      </>
    ),
  },
  {
    id: 'cli',
    title: 'cli',
    body: (
      <>
        <p>
          <code>konfig</code> is a single static binary that wraps the controlplane api. it takes
          the endpoint and token from <code>--endpoint</code>/<code>--token</code>, then{' '}
          <code>KONFIG_ENDPOINT</code>/<code>KONFIG_TOKEN</code>, then the config file{' '}
          <code>konfig login</code> writes (<code>~/.config/konfig/config.json</code> on linux), and
          finally falls back to <code>http://localhost:8080</code>. add <code>-o json</code> (or set{' '}
          <code>KONFIG_OUTPUT=json</code>) for raw output.
        </p>
        <p>targeted fleet execution selects agents by their facts and fans out over nats:</p>
        <CodeBlock
          language="bash"
          code={`konfig run --fact role=web command 'systemctl reload traefik'
konfig run --fact role=web --fact env=prod package traefik
konfig run --fact role=web --batch 25% converge   # in waves, not all at once
konfig run --fact role=web --targets              # list the matched agents, dispatch nothing`}
        />
        <p>
          the functions are <code>ping</code>, <code>command</code>, <code>package</code>,{' '}
          <code>service</code>, <code>file</code>, <code>converge</code>, <code>reboot</code> and{' '}
          <code>query</code> (read-only: <code>disk</code>, <code>memory</code>, <code>load</code>,{' '}
          <code>uptime</code>, <code>interfaces</code>, <code>packages</code>): the same set a{' '}
          <a href="#events">reactor</a>, a <a href="#orchestrations">schedule</a> and an
          orchestration step call. <code>--fact</code> is repeatable and every one must match:{' '}
          <code>role=web</code> is equals (or a glob match when the value contains <code>*</code>,{' '}
          <code>?</code> or <code>[</code>), <code>env!=prod</code> is not equals,{' '}
          <code>'env in a,b'</code> is one of, and a bare <code>datacenter</code> means the fact is
          set. <code>--agent &lt;id&gt;</code> picks agents by id. a run with neither reaches every
          agent in the organisation, so it is refused without <code>--yes</code>. flags go before
          the function. results stream live, and <code>--batch</code> (a count or a percent) paces
          the fan-out instead of reaching every matching agent at once. push and preview
          configuration with <code>apply</code> and <code>test</code>:
        </p>
        <CodeBlock
          language="bash"
          code={`konfig apply -f traefik.hcl --agent web-01     # per-machine override
konfig apply --profile "web servers"           # resolve and converge a profile
konfig test --agent web-01                     # dry-run: per-resource "would change"`}
        />
        <p>
          <code>test</code> previews what the controlplane already has. to preview a change that has
          not merged yet, <code>plan</code> takes a git ref instead:
        </p>
        <CodeBlock
          language="bash"
          code={`konfig plan --ref my-branch                    # what this branch would change, fleet-wide
konfig plan --ref $GITHUB_SHA -o json          # for a pull request comment
konfig plan --ref main --exit-zero             # report without gating the merge`}
        />
        <p>
          the controlplane clones the ref, renders every enrolled agent's would-be state with the
          same code a converge uses, and diffs it against the state each one was last sent. nothing
          is dispatched, no agent is contacted, and the org's stored configuration is untouched. ssh
          hosts are not planned. an agent that has never converged has no baseline to compare
          against and is reported as such rather than counted as a change. the report names
          resources (<code>file.nginx_conf changed</code>) and never their contents, so it is safe
          to paste into a pull request even when the change touches a{' '}
          <a href="#secrets">sealed value</a>; use <code>test</code> when you want the bodies.
        </p>
        <p>
          every command exits <strong>0</strong> when everything asked for succeeded,{' '}
          <strong>1</strong> when the work ran and something failed (a failed resource, a failed
          agent, a dry run that failed), <strong>2</strong> for a wrong command line and{' '}
          <strong>3</strong> when the controlplane could not be reached or refused the session.{' '}
          <code>plan</code> exits <strong>4</strong> when the ref would change something, so a ci
          job can tell "needs a human to read it" from a plan that never ran;{' '}
          <code>--exit-zero</code> reports without gating.
        </p>
        <p>
          the rest mirror the controlplane: <code>agents</code>, <code>agent &lt;id&gt;</code>,{' '}
          <code>state &lt;agent&gt;</code>, <code>tasks &lt;agent&gt;</code> and <code>jobs</code>{' '}
          inspect the fleet (<code>jobs cancel</code> and <code>jobs rerun</code> act on a run);{' '}
          <code>audit</code> reads the <a href="#access">audit log</a>; <code>events</code> tails
          the live stream; <code>profiles</code>, <code>values</code>, <code>modules</code>,{' '}
          <code>reactors</code>, <code>orchestrations</code> (with <code>run</code> and{' '}
          <code>runs</code>), <code>schedules</code> and <code>ssh-hosts</code> list{' '}
          <a href="#config-repo">config objects</a> and run workflows; <code>files</code> and{' '}
          <code>git-source</code> manage the store; <code>enrolments</code> manages agent
          identities. <code>seal</code> encrypts a <a href="#secrets">secret</a> on your machine
          after fetching the org's public sealing key, so it needs a session but never sends the
          plaintext. <code>validate</code> and <code>fmt</code> check and format a{' '}
          <a href="#config-repo">config repo</a> and need no controlplane at all.{' '}
          <code>konfig version</code> prints the binary's version, commit and build date, which is
          what a bug report needs and how a cli/controlplane skew is spotted (the controlplane
          answers the same at <code>/version</code>). <code>konfig help</code> lists every command,
          and <code>konfig completion bash</code> prints shell completion.
        </p>
      </>
    ),
  },
]
