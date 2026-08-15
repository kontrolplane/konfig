import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowUpIcon, InfoIcon, Link2Icon, ShieldCheckIcon, type LucideIcon } from 'lucide-react'
import type { AgentStatus } from '@/lib/api/types'
import { StatusBadge } from '@/components/StatusBadge'
import { CodeBlock } from '@/components/CodeBlock'
import { cn } from '@/lib/utils'

// Static end-user documentation. Sections are data so the table of contents and
// the body stay in sync; copy is written lowercase, while `code`/`pre` and
// inputs keep their real case.
type Section = { id: string; title: string; body: ReactNode }

// Aside for a note or a security caveat. A security variant gains a left accent
// rule so it reads as heavier guidance without leaving the restrained palette.
function Callout({
  icon: Icon = InfoIcon,
  variant = 'note',
  children,
}: {
  icon?: LucideIcon
  variant?: 'note' | 'security'
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'flex gap-3 rounded-lg border px-4 py-3',
        variant === 'security'
          ? 'border-border border-l-2 border-l-foreground/50 bg-muted/30'
          : 'border-border bg-muted/40',
      )}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="text-[13px] leading-relaxed text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] [&_code]:text-foreground [&_strong]:font-semibold [&_strong]:text-foreground">
        {children}
      </div>
    </div>
  )
}

// One row of the agent status reference: the real status badge beside its
// meaning, so the docs match exactly what the rest of the app renders. A
// term/description pair, so the badge is announced as the label of its meaning
// rather than as loose text next to it; the rows live in a `dl` below.
function StatusRow({ status, children }: { status: AgentStatus; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3">
      <dt className="w-28 shrink-0">
        <StatusBadge status={status} />
      </dt>
      <dd className="text-[13px] leading-relaxed text-muted-foreground">{children}</dd>
    </div>
  )
}

const sections: Section[] = [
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
          sign in with github. an agent registers itself when it starts and appears under{' '}
          <strong>agents</strong> within a few seconds, reporting its status, os/arch, and facts.
          from there you apply configuration, inspect desired state, and dispatch fleet runs.
        </p>
      </>
    ),
  },
  {
    id: 'applying',
    title: 'applying configuration',
    body: (
      <>
        <p>
          everything an agent converges to is a declarative <strong>hcl</strong> document listing
          resources as docker-bake-style blocks. host-specific values are filled in with hcl's
          native <code>${'{...}'}</code> interpolation before parsing. apply one to a single agent
          by id:
        </p>
        <CodeBlock
          code={`package "traefik" {
  ensure = "present"
}

file "traefik-config" {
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
  watch  = [file.traefik-config]   # restart when the config changes
}`}
        />
        <Callout>
          multiline file content uses an hcl heredoc: <code>&lt;&lt;-EOT ... EOT</code>. the{' '}
          <code>&lt;&lt;-</code> form strips leading indentation, and <code>${'{...}'}</code>{' '}
          interpolation still applies inside it.
        </Callout>
        <p>
          an applied document becomes the agent's <strong>desired state</strong>: persisted,
          re-issued on reconnect, and re-converged periodically to repair drift. every resource is
          idempotent: the agent reports <code>changed</code> the first time and{' '}
          <code>unchanged</code> after.
        </p>
        <p>
          resources reference each other to order a converge and react to change: with{' '}
          <code>require</code>, <code>watch</code>, and <code>on_changes</code> requisites, covered{' '}
          <a href="#requisites">below</a>.
        </p>
        <Callout>
          preview a converge without writing anything: <strong>test</strong> reports what{' '}
          <em>would</em> change, per resource, for one agent or every matching agent in a profile.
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
          each resource is labelled by name and converged idempotently; <code>ensure</code> selects
          the target state where applicable. the core types are:
        </p>
        <ul>
          <li>
            <strong>file</strong>: manage a file, directory, symlink, or absence. inline{' '}
            <code>content</code>, or pull from the <a href="#file-store">file store</a> with{' '}
            <code>source</code>.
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
            <strong>command</strong>: the escape hatch: run a command, made idempotent with a{' '}
            <code>creates</code>, <code>unless</code>, or <code>only_if</code> guard.
          </li>
          <li>
            <strong>user / group</strong>: accounts, ownership, and authorised keys.
          </li>
          <li>
            <strong>cron</strong>: a managed crontab entry keyed by name.
          </li>
          <li>
            <strong>git / archive</strong>: clone a repo at a revision, or fetch, checksum, and
            extract a tarball.
          </li>
          <li>
            <strong>sysctl / mount / kernel_module</strong>: runtime kernel and mount state.
          </li>
          <li>
            <strong>line_in_file / block_in_file</strong>: manage a single line or a marked block
            inside an existing file, in place.
          </li>
          <li>
            <strong>beacon</strong>: watch a local condition and emit a fleet{' '}
            <a href="#events">event</a> when it changes.
          </li>
        </ul>
        <p>a few examples across the catalogue:</p>
        <CodeBlock
          code={`file "app-dir" {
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
          converge and react to change. a converge runs as a single ordered state run, topologically
          sorted so a referenced resource is applied first.
        </p>
        <ul>
          <li>
            <strong>require</strong>: run this resource after the named ones, and skip it if any of
            them failed.
          </li>
          <li>
            <strong>watch</strong>: order like <code>require</code>, and additionally refresh a
            service (restart it) when a watched resource changed.
          </li>
          <li>
            <strong>on_changes</strong>: run this resource only when a named resource changed.
          </li>
        </ul>
        <CodeBlock
          code={`package "traefik" { ensure = "present" }

file "traefik-config" {
  path    = "/etc/traefik/traefik.yml"
  content = <<-EOT
    log:
      level: INFO
  EOT
  require = [package.traefik]     # write config after the package is present
}

service "traefik" {
  ensure = "running"
  watch  = [file.traefik-config]  # restart traefik when its config changed
}`}
        />
        <p>
          a requisite names the resource it depends on, as above. quoting the id (
          <code>require = ["package.traefik"]</code>) means the same thing, but a reference is
          checked as the document is parsed, so a typo fails there instead of at converge. a name
          that is not a bare identifier (a <code>mount</code> is labelled by its mount point) is
          reached with <code>mount["/srv/backups"]</code>.
        </p>
        <p>
          the converge report names each resource's outcome, for example{' '}
          <code>file.traefik-config: changed</code> and{' '}
          <code>service.traefik: restarted (watch)</code>.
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
          every agent reports <code>hostname</code>, <code>os</code>, and <code>arch</code>{' '}
          automatically. operators add custom facts: <code>role</code>, <code>env</code>,{' '}
          <code>datacenter</code>: through the <code>AGENT_FACTS</code> environment variable or an{' '}
          <code>/etc/konfig/facts</code> file. built-in facts always win, so they cannot be spoofed.
        </p>
        <p>
          facts are both the targeting input and the interpolation context. every agent exposes{' '}
          <code>hostname</code>, <code>os</code>, <code>arch</code>, <code>agent_id</code>, and{' '}
          <code>name</code> as hcl variables, alongside matched <a href="#targeting">value</a> data
          as <code>value.&lt;key&gt;</code>. reference them inline with <code>${'{...}'}</code> and
          they are resolved before the document is parsed:
        </p>
        <CodeBlock
          code={`file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig on \${hostname} (\${os}/\${arch}), env \${value.env}\\n"
}`}
        />
        <Callout>
          referencing a name that is not set: an unknown fact or an absent <code>value</code> key:
          is an error, so a document never silently converges with a blank where a real value was
          meant to go.
        </Callout>
        <p>
          because <code>${'{...}'}</code> is hcl interpolation, a <strong>literal</strong>{' '}
          <code>${'{'}</code> in file content, such as a shell <code>${'{VAR}'}</code> or a systemd{' '}
          <code>${'{X}'}</code>, must be escaped as <code>$${'{'}</code>:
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
            agents by their facts. at converge time the controlplane renders and merges every
            matching profile in priority order, then layers the agent's manual <code>apply</code> on
            top.
          </li>
          <li>
            <strong>values</strong>: org data targeted by a selector like a profile, but carrying a
            key/value <code>data</code> map instead of resources. merged data is exposed to
            documents as <code>value.&lt;key&gt;</code>, keeping the data a machine renders with
            separate from the config.
          </li>
          <li>
            <strong>modules</strong>: reusable, parameterised documents. a profile <em>includes</em>{' '}
            a module with <code>args</code>; it renders with the agent's facts, <code>value</code>,
            and a <code>params.&lt;name&gt;</code> map, expanding before the profile's own document.
          </li>
        </ul>
        <p>
          a selector is a list of <code>requirement</code>s that must all hold (an empty selector
          targets every agent). operators are <code>equals</code>/<code>not_equals</code>,{' '}
          <code>matches</code> (glob), <code>in</code> (with <code>values</code>), and{' '}
          <code>exists</code>:
        </p>
        <CodeBlock
          code={`requirement {
  fact     = "role"
  operator = "equals"
  value    = "web"
}`}
        />
        <Callout>
          profiles, values, modules, the file store, and git sources are all{' '}
          <strong>org-scoped</strong> and available only when authentication is enabled. an agent
          joins an organisation by enrolling with that org's <strong>agent token</strong>, shown on
          the organisation page.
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
          a secret is a <strong>sealed value</strong>. run <code>konfig seal</code> to encrypt a
          string against the org's public key; it prints an <code>ENC[...]</code> token that is safe
          to commit. drop that token into a <code>value</code>'s <code>data</code> map like any
          other datum: there is no separate secret type.
        </p>
        <CodeBlock
          language="bash"
          code={`konfig seal --value 's3cr3t'      # or: printf s3cr3t | konfig seal`}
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
          only the controlplane can open an <code>ENC[...]</code> token, and only while rendering a
          matching agent's desired state. the plaintext reaches the agent, never the browser, and is
          scrubbed from that agent's task reports and logs.
        </p>
        <Callout icon={ShieldCheckIcon} variant="security">
          opening secrets requires the controlplane to run with <code>KONFIG_MASTER_KEY</code>{' '}
          (base64, 32 bytes), which encrypts each org's sealing key at rest. leave it unset and
          secrets are disabled: <code>ENC[...]</code> values are dispatched verbatim, never opened.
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
          repository and synced to an org: konfig's <strong>gitops</strong> model. a repo has two
          parts: a <code>konfig.hcl</code> <strong>manifest</strong> at the root, and a{' '}
          <code>files/</code> directory of artifacts for the <a href="#file-store">file store</a>.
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
          <code>module</code> points at its resource document by path; that file's body is the hcl
          converged onto agents.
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
        <CodeBlock
          language="bash"
          code={`konfig git-source set https://github.com/acme/config.git main
konfig git-source sync        # trigger now, or wait for the two-minute poll
konfig git-source             # status: last sha, last sync, errors`}
        />
        <Callout>
          sync is <strong>authoritative</strong>: it upserts what the manifest declares and{' '}
          <strong>prunes</strong> anything it no longer does, so git is the single source of truth,
          and a changed sync re-converges online agents. a repo with no <code>konfig.hcl</code>{' '}
          syncs its <code>files/</code> only.
        </Callout>
        <p>
          validate a repo locally, with no controlplane, as a ci check on config prs:{' '}
          <code>konfig validate -d .</code> parses the manifest and every document, resolves{' '}
          <code>include</code> and <code>konfig://</code> references, and fails on duplicate names,
          bad cron expressions, or dangling references.
        </p>
      </>
    ),
  },
  {
    id: 'file-store',
    title: 'file store',
    body: (
      <>
        <p>
          instead of pasting a file's body into a <code>file</code> resource, put it in the org{' '}
          <strong>file store</strong>: uploaded directly, or synced from a{' '}
          <a href="#config-repo">config repo</a>'s <code>files/</code> directory: and reference it
          by name with <code>source = "konfig://&lt;name&gt;"</code>:
        </p>
        <CodeBlock
          code={`file "traefik-config" {
  path   = "/etc/traefik/traefik.yml"
  source = "konfig://traefik.yml"       # content comes from the store
}`}
        />
        <p>
          a source is dispatched to the agent as a content <strong>hash</strong>, not the bytes. the
          agent fetches the content over its existing nats connection, verifies the sha256, and
          caches it: an unchanged converge transfers nothing.
        </p>
        <p>
          sourced files are served <strong>verbatim</strong> by default. add{' '}
          <code>render = true</code> to template the content first: the controlplane renders it as a
          go template with the agent's facts and <code>value</code>, then inlines the result. tags
          look like <code>{'{{ .hostname }}'}</code>, so they never clash with a literal shell{' '}
          <code>${'{VAR}'}</code> in the file, and an unknown name is an error, never a blank:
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
          with the app key, exchanges it for an installation token scoped to the repos you grant,
          and clones with that. the token is fetched per sync and never stored. set the app up once:
        </p>
        <ul>
          <li>
            <strong>create the app</strong> at github → settings → developer settings → github apps
            → new github app. set the <strong>homepage url</strong> to your controlplane.
          </li>
          <li>
            set the <strong>setup url</strong> (under "post installation") to{' '}
            <code>&lt;controlplane&gt;/git-source/github/setup</code> and tick{' '}
            <strong>redirect on update</strong>. leave the oauth callback url and the webhook empty;
            konfig uses installation tokens, not user auth.
          </li>
          <li>
            under <strong>repository permissions</strong>, grant{' '}
            <strong>contents: read-only</strong> (all a clone needs).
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
          then, on the source page: point the git source at your private repo, click{' '}
          <strong>connect a github app</strong>, and install it on the org and repos you want.
          github returns you to konfig and every sync clones privately from then on.
        </p>
        <Callout>
          this app is separate from the github login used to sign in to konfig. it grants the
          controlplane read access to clone, nothing more, and needs no oauth callback or webhook.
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
          the fleet emits <strong>events</strong>: agent lifecycle changes, job and state-run
          results, and <strong>beacon</strong> firings. a <code>beacon</code> resource watches one
          local condition and emits an event only when it <em>changes</em>: edge-triggered, not on
          every poll:
        </p>
        <CodeBlock
          code={`beacon "root-disk" {
  type        = "disk"     # file · service · disk
  mount_point = "/"
  threshold   = 85         # emit disk_high above 85% used
  interval    = 60         # seconds; default 10
}`}
        />
        <p>
          tail the live stream with <code>konfig events</code>. a <strong>reactor</strong> turns an
          event into an action: declared in <a href="#config-repo">the manifest</a>, it matches
          events by <code>category</code> and <code>event</code> (empty matches any) and fires{' '}
          <code>converge</code> (re-apply the agent), <code>run</code> (a fleet{' '}
          <code>function</code>), or <code>webhook</code> (post the event json) against the agent
          the event names, debounced per agent.
        </p>
        <CodeBlock
          code={`reactor "restart-nginx-when-down" {
  category = "beacon"
  event    = "service_down"
  action   = "run"
  function = "service"
  args     = { name = "nginx", action = "restart" }
}`}
        />
      </>
    ),
  },
  {
    id: 'orchestrations',
    title: 'orchestrations & schedules',
    body: (
      <>
        <p>
          an <strong>orchestration</strong> is an ordered, multi-agent runbook. each{' '}
          <code>step</code> fans a fleet <code>function</code> out to the agents its selector
          matches, optionally in rolling <code>batch</code>es, gated on earlier steps with{' '}
          <code>require</code>:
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
          a failed step stops the run unless it sets <code>continue_on_failure</code>. run one on
          demand with <code>konfig orchestrations run &lt;name&gt;</code>. a{' '}
          <strong>schedule</strong> fires on a cron expression: either a fleet <code>function</code>{' '}
          against a selector, or a named <code>orchestration</code>:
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
          <code>facts</code>, and the same selectors, profiles, and values target it like any agent.
          the controlplane runs functions over ssh and, for <code>converge</code>, copies an applier
          binary and the rendered state to the host and runs it there:
        </p>
        <CodeBlock
          code={`ssh_host "legacy-db-01" {
  address = "10.0.5.12"
  user    = "admin"       # default root
  port    = 22
  facts   = { role = "db", env = "prod" }
}`}
        />
        <Callout icon={ShieldCheckIcon} variant="security">
          ssh dispatch needs the controlplane to hold <code>KONFIG_SSH_KEY</code> (its private key)
          and <code>KONFIG_SSH_KNOWN_HOSTS</code> (to verify host keys); <code>converge</code>{' '}
          additionally needs <code>KONFIG_APPLIER_BINARY</code> matching the host's os/arch. unset,
          ssh hosts are simply not dispatched to.
        </Callout>
      </>
    ),
  },
  {
    id: 'deployment',
    title: 'running & modes',
    body: (
      <>
        <p>the controlplane runs in one of two modes, chosen by whether it has a database:</p>
        <ul>
          <li>
            <strong>in-memory</strong>: no <code>DATABASE_URL</code>. state lives in memory and
            every api route is open. for local development.
          </li>
          <li>
            <strong>postgres</strong>: <code>DATABASE_URL</code> set. state persists, github login
            is enabled, and all routes are guarded. profiles, values, modules, the file store, and
            git sources are available only here.
          </li>
        </ul>
        <p>
          an agent needs only an outbound <code>NATS_URL</code> and, to join an organisation, that
          org's enrolment token as <code>AGENT_TOKEN</code> (the global token leaves it unassigned).
          add custom facts with <code>AGENT_FACTS</code>:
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
        <Callout icon={ShieldCheckIcon} variant="security">
          the agent converges with the privileges it runs as, and credentials cross the network:
          terminate tls in front of the controlplane and secure the nats connection in production.
          treat the enrolment token as an access boundary, not a sandbox.
        </Callout>
      </>
    ),
  },
  {
    id: 'statuses',
    title: 'agent status',
    body: (
      <>
        <p>each agent reports one status, surfaced on the agents list and detail pages:</p>
        <dl className="space-y-2.5">
          <StatusRow status="online">connected to the controlplane and converging.</StatusRow>
          <StatusRow status="unreachable">
            enrolled but not currently answering over nats.
          </StatusRow>
          <StatusRow status="offline">
            not connected; desired state is re-issued on reconnect.
          </StatusRow>
        </dl>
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
          <code>konfig</code> is a single static binary that wraps the controlplane api. connection
          settings come from flags, then <code>KONFIG_ENDPOINT</code>/<code>KONFIG_TOKEN</code>,
          then <code>~/.config/konfig/config.json</code>. add <code>-o json</code> for raw output.
        </p>
        <p>targeted fleet execution selects agents by their facts and fans out over nats:</p>
        <CodeBlock
          language="bash"
          code={`konfig run --fact role=web command 'systemctl reload traefik'
konfig run --fact role=web --fact env=prod package traefik`}
        />
        <p>
          <code>--fact key=value</code> is repeatable and ANDs; a glob value uses{' '}
          <code>matches</code>, otherwise <code>equals</code>. results stream live. push and preview
          configuration with <code>apply</code> and <code>test</code>:
        </p>
        <CodeBlock
          language="bash"
          code={`konfig apply -f traefik.hcl --agent web-01     # per-machine override
konfig apply --profile "web servers"           # resolve and converge a profile
konfig test --agent web-01                     # dry-run: per-resource "would change"`}
        />
        <p>
          the rest mirror the controlplane: <code>agents</code>, <code>state &lt;agent&gt;</code>,
          and <code>jobs</code> inspect the fleet; <code>events</code> tails the live stream;{' '}
          <code>reactors</code>, <code>orchestrations</code> (with <code>run</code> and{' '}
          <code>runs</code>), <code>schedules</code>, and <code>ssh-hosts</code> list{' '}
          <a href="#config-repo">config objects</a> and run workflows; <code>files</code> and{' '}
          <code>git-source</code> manage the store; <code>seal</code> encrypts a{' '}
          <a href="#secrets">secret</a> and <code>validate</code> checks a config repo. run{' '}
          <code>konfig completion bash</code> for shell completion.
        </p>
      </>
    ),
  },
]

export function View() {
  const [activeId, setActiveId] = useState(sections[0].id)

  // Scroll-spy: highlight the section nearest the top of the viewport in the
  // table of contents. The bottom rootMargin biases selection toward whatever
  // the reader has scrolled to, rather than whatever is merely on screen.
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible[0]) setActiveId(visible[0].target.id)
      },
      { rootMargin: '0px 0px -70% 0px' },
    )
    for (const s of sections) {
      const el = document.getElementById(s.id)
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [])

  return (
    <div className="pb-4">
      <header className="border-b border-border pb-8">
        <div className="flex items-center gap-2.5 font-mono text-[11px] uppercase tracking-[0.2em] text-muted-foreground">
          konfig
          <span aria-hidden className="h-px w-6 bg-border" />
          guide
        </div>
        <h1 className="mt-3 text-[32px] font-semibold leading-none tracking-tight text-foreground">
          documentation
        </h1>
        <p className="mt-4 max-w-2xl text-[15px] leading-7 text-muted-foreground">
          how to declare, apply, and target machine configuration with konfig: from a first converge
          through resources and profiles to secrets, the config repo, and fleet automation.
        </p>
        {/* wraps rather than overflowing: the strap line is four words wide and
            the console is used on a narrow window as often as a wide one. */}
        <div className="mt-5 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
          <span>declarative</span>
          <span aria-hidden className="h-3 w-px bg-border" />
          <span>hcl</span>
          <span aria-hidden className="h-3 w-px bg-border" />
          <span>nats</span>
          <span aria-hidden className="h-3 w-px bg-border" />
          <span>idempotent</span>
        </div>
      </header>

      <div className="mt-10 flex flex-col gap-12 lg:flex-row lg:items-start">
        {/* The contents outrun a short window, and a sticky element clipped by
            the viewport cannot be scrolled to, so it scrolls itself. */}
        <nav
          aria-labelledby="contents-label"
          className="lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:w-56 lg:shrink-0 lg:overflow-y-auto"
        >
          <p
            id="contents-label"
            className="mb-4 font-mono text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground"
          >
            on this page
          </p>
          <ul>
            {sections.map((s) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  // Scroll-spy shows the reader's place visually; name it too, so
                  // it is not colour and weight alone.
                  aria-current={activeId === s.id ? 'location' : undefined}
                  className={cn(
                    'block border-l-2 py-1.5 pl-4 text-[13px] transition-colors',
                    activeId === s.id
                      ? 'border-foreground font-medium text-foreground'
                      : 'border-border/60 text-muted-foreground hover:border-foreground/40 hover:text-foreground',
                  )}
                >
                  {s.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 max-w-2xl flex-1">
          {sections.map((s) => (
            <section
              key={s.id}
              id={s.id}
              aria-labelledby={`${s.id}-heading`}
              className="scroll-mt-8 mt-12 border-t border-border pt-12 first:mt-0 first:border-t-0 first:pt-0"
            >
              {/* The heading owns the anchor, not the other way round, so the
                  section keeps its place in the document outline while still
                  handing the reader a link to quote. */}
              <h2
                id={`${s.id}-heading`}
                className="mb-4 text-[22px] font-semibold tracking-tight text-foreground"
              >
                <a href={`#${s.id}`} className="group inline-flex w-fit items-center gap-2">
                  {s.title}
                  <Link2Icon
                    aria-hidden
                    className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                  />
                </a>
              </h2>
              <div className="space-y-4 text-sm leading-7 text-muted-foreground [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:decoration-border [&_a]:underline-offset-4 hover:[&_a]:decoration-foreground [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[12.5px] [&_:not(pre)>code]:text-foreground [&_li]:relative [&_li]:pl-5 [&_li]:before:absolute [&_li]:before:left-0.5 [&_li]:before:top-[0.7em] [&_li]:before:size-[5px] [&_li]:before:rounded-full [&_li]:before:bg-muted-foreground/60 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:space-y-2.5 [&_ul]:pl-0">
                {s.body}
              </div>
            </section>
          ))}

          <div className="mt-12 border-t border-border pt-6">
            <a
              href="#getting-started"
              className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowUpIcon aria-hidden className="size-3.5" />
              back to top
            </a>
          </div>
        </div>
      </div>
    </div>
  )
}
