import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowUpIcon, InfoIcon, Link2Icon, ShieldCheckIcon, type LucideIcon } from 'lucide-react'
import type { AgentStatus } from '@/lib/api/types'
import { StatusBadge } from '@/components/StatusBadge'
import { CodeBlock } from '@/components/CodeBlock'
import { PageHeader } from '@/components/PageHeader'
import { Prose } from '@/components/Prose'
import { labelClass } from '@/components/typography'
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
      {/* The third copy of the code-chip/strong chain this page carried. Muted
          and one step smaller than the body it interrupts, because a callout is
          an aside: everything else about how it reads comes from Prose. */}
      <Prose className="max-w-none text-ui leading-relaxed text-muted-foreground">{children}</Prose>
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
      <dd className="text-ui leading-relaxed text-muted-foreground">{children}</dd>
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
          <a href="#access">sign in</a> with github, or with a username and password where the
          deployment offers one. an agent registers itself when it starts and appears under{' '}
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
          an applied document becomes the agent's <strong>desired state</strong>: persisted,
          re-issued on reconnect, and re-converged every five minutes to repair drift (the cadence
          is{' '}
          <a href="#deployment">
            <code>DRIFT_INTERVAL</code>
          </a>
          ). every resource is idempotent: the agent reports <code>changed</code> the first time and{' '}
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
            <strong>sysctl / mount / kernel_module</strong>: kernel and mount state.{' '}
            <code>persist = true</code> on a <code>sysctl</code> or a <code>mount</code> converges
            the drop-in under <code>/etc/sysctl.d</code> or the <code>/etc/fstab</code> entry
            alongside the running value, so a reboot does not undo it. Without it the resource
            manages the running system only.
          </li>
          <li>
            <strong>line_in_file / block_in_file</strong>: manage a single line or a marked block
            inside an existing file, in place.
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
            <strong>beacon</strong>: watch a local condition and emit a fleet{' '}
            <a href="#events">event</a> when it changes.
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
          <code>require = ["package.traefik"]</code>) means the same thing, but a reference is
          checked as the document is parsed, so a typo fails there instead of at converge. a name
          that is not a bare identifier (a <code>mount</code> is labelled by its mount point) is
          reached with <code>mount["/srv/backups"]</code>.
        </p>
        <p>
          the converge report names each resource's outcome, for example{' '}
          <code>file.traefik_config: changed</code> and{' '}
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
          every agent reports a set of facts about its host automatically: <code>hostname</code>,{' '}
          <code>fqdn</code>, <code>os</code>, <code>arch</code>, <code>cpus</code>,{' '}
          <code>memory</code>, <code>ip</code> and <code>ips</code> (every non-loopback address,
          comma separated), <code>distro</code>, <code>distro_version</code>, <code>kernel</code>,{' '}
          <code>virtual</code> (the hypervisor or container runtime, or <code>physical</code>),{' '}
          <code>package_manager</code>, and <code>init</code>. an agent that was asked for it also
          reports its patch posture: <code>pending_updates</code>, <code>security_updates</code> and{' '}
          <code>reboot_required</code>, read from the package metadata the host already has - konfig
          never refreshes an index to answer a fact. a host whose package manager cannot classify a
          security update omits that fact rather than reporting zero, because &ldquo;none&rdquo; and
          &ldquo;nobody could tell&rdquo; are different answers and only one means the host is
          clean. the console&rsquo;s <strong>patch</strong> page reads all three, beside the
          installed-package inventory a <code>query packages</code> collects and whatever advisory
          data says about it. that page, the per-host <strong>packages</strong> tab and{' '}
          <code>konfig vulnerabilities</code> are one feature, and the whole of it is off unless the
          control plane sets <code>KONFIG_ADVISORIES_ENABLED=true</code>: opting in is the same
          decision as agreeing to the lookup, since asking sends the fleet&rsquo;s package names and
          versions to the advisory service. the three facts are their own opt-in, per host: set{' '}
          <code>KONFIG_PATCH_FACTS_ENABLED=true</code> on the agent, since they are the one fact
          collection that forks a package manager and a fleet that never asks the patch question
          should not pay for it. with it on they target like any other fact —{' '}
          <code>konfig run converge --fact security_updates!=0</code> — whether or not the control
          plane has the advisory half turned on. konfig reports exposure from what hosts said they
          hold; it relays advisory data and is not a scanner. on a cloud instance it also reports{' '}
          <code>cloud</code>, <code>instance_id</code>, <code>instance_type</code>,{' '}
          <code>region</code> and <code>availability_zone</code>: the provider is identified from
          local dmi first, so a host that is not in a cloud makes no network request to find that
          out.
        </p>
        <p>
          operators add custom facts: <code>role</code>, <code>env</code>, <code>datacenter</code>:
          through the <code>AGENT_FACTS</code> environment variable, an{' '}
          <code>/etc/konfig/facts</code> file, or an executable in <code>/etc/konfig/facts.d/</code>{' '}
          that prints <code>key=value</code> lines: which is how a host reports something konfig has
          no way to know, like a rack position or a licence tier. built-in facts always win, so they
          cannot be spoofed.
        </p>
        <Callout>
          the probed facts are cached for five minutes, so a heartbeat every ten seconds does not
          re-fork <code>uname</code> and re-walk <code>PATH</code> six times a minute. custom facts
          are re-read every time, because they are the channel through which a fact is meant to
          change while the agent runs. <code>KONFIG_FACTS_TTL</code> changes the interval on a host
          where something genuinely moves faster.
        </Callout>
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
        <p>
          a fleet whose secrets already live in something else does not have to seal them again. a{' '}
          <code>value</code> datum can instead reference the controlplane's own environment or
          filesystem, resolved at the same moment as a sealed token and scrubbed the same way:
        </p>
        <CodeBlock
          code={`value "db-credentials" {
  data = {
    db_password = "env://APP_DB_PASSWORD"        # from the controlplane's environment
    api_key     = "file:///run/secrets/api_key"  # from a mounted secret file
  }
}`}
        />
        <Callout icon={ShieldCheckIcon} variant="security">
          opening secrets requires the controlplane to run with <code>KONFIG_MASTER_KEY</code>{' '}
          (base64, 32 bytes), which encrypts each org's sealing key at rest. leave it unset and
          secrets are disabled: <code>ENC[...]</code> values are dispatched verbatim, never opened.
        </Callout>
        <Callout icon={ShieldCheckIcon} variant="security">
          <code>env://</code> and <code>file://</code> are closed until an operator opens them: a{' '}
          <a href="#config-repo">config repo</a> is untrusted input, so left open they would read
          anything the controlplane can. <code>SECRETS_ENV_ALLOW</code> names the variables a value
          may read (a trailing <code>*</code> makes an entry a prefix) and{' '}
          <code>SECRETS_FILE_ROOT</code> is the one directory <code>file://</code> may read inside.
          konfig's own secrets, the master key and the signing and app keys among them, are refused
          even when the allow-list would match. an unresolved reference is left in place and logged,
          never quietly blank.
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
        <Callout>
          a <code>parameter</code> with a <code>default</code> is optional, and{' '}
          <code>default = ""</code> is a real declaration: optional, and empty unless an include
          passes it. a parameter with no default at all is <strong>required</strong>. nothing fails
          at converge if an include omits one: it renders as an empty string on the host, which is
          why <code>konfig validate</code> and the profile page both flag it.
        </Callout>
        <Callout>
          <strong>the format is additive-only</strong>. a repository that parses against one konfig
          release parses against every later release before the next major: block types and
          attributes are added, never removed or renamed, and an optional attribute never becomes
          required. so upgrading konfig is not something your config repository has to be migrated
          for. this is enforced rather than intended: the hcl structs are snapshotted and a test
          fails the build on any removal, so it cannot be broken by a tidy-up that looked harmless.
        </Callout>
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
          rather than waiting out the poll, let the forge say when: <code>konfig git-source</code>{' '}
          prints the org's <code>webhook_secret</code>, and a push webhook pointed at{' '}
          <code>&lt;controlplane&gt;/git-source/webhook/&lt;secret&gt;</code> syncs on merge. the
          secret is the whole credential, carried in the path, so the forge needs no account here;
          treat the url as one.
        </p>
        <p>
          two commands check a repo locally, with no controlplane, so they run as ci on config prs.{' '}
          <code>konfig validate -d .</code> parses the manifest and every document, resolves{' '}
          <code>include</code> and <code>konfig://</code> references, and fails on duplicate names,
          bad cron expressions, or dangling references. <code>konfig fmt</code> rewrites the same
          tree to canonical hcl:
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
          instead of pasting a file's body into a <code>file</code> resource, put it in the org{' '}
          <strong>file store</strong>: uploaded directly, or synced from a{' '}
          <a href="#config-repo">config repo</a>'s <code>files/</code> directory: and reference it
          by name with <code>source = "konfig://&lt;name&gt;"</code>:
        </p>
        <CodeBlock
          code={`file "traefik_config" {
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
          code={`beacon "root_disk" {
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
        <h3>consuming the stream yourself</h3>
        <p>
          konfig has no returner plugin system, deliberately: the event bus is something you can
          point a consumer at, so shipping results into elasticsearch, paging on a failed converge,
          or writing your own audit trail is a subscription rather than an in-tree plugin and an
          agent redeploy. every event is published on nats as{' '}
          <code>events.&lt;org&gt;.&lt;category&gt;.&lt;name&gt;</code>, and the subject <em>is</em>{' '}
          the filter:
        </p>
        <CodeBlock
          language="bash"
          code={`events.>                        every event, every organisation
events.<org-uuid>.>             one organisation
events.*.beacon.>               every beacon firing
events.*.state.result           every converge result
events.*.config.sync_failed     the one an on-call channel wants`}
        />
        <p>
          a runnable consumer lives at <code>examples/event-consumer</code>, with the connection
          handling already correct (unlimited reconnects, jittered backoff, manual ack after the
          work rather than before). <code>-durable</code> makes it a jetstream consumer that resumes
          where it stopped:
        </p>
        <CodeBlock
          language="bash"
          code={`go run ./examples/event-consumer -subject 'events.*.state.result' -durable my-sink`}
        />
        <Callout>
          the stream is <strong>bounded and in memory</strong>: 10,000 messages or 24 hours,
          whichever comes first, and a controlplane restart empties it. a durable consumer resumes
          where it stopped, but one that was down longer than that has missed events. that is the
          right trade for a notification stream and the wrong one for a ledger: if what you are
          building must not miss anything, the <a href="#access">audit log</a> in postgres is the
          durable record. events are also <strong>dropped rather than queued</strong> when a
          consumer falls behind, because backpressure on notifications must never become
          backpressure on the fleet's ingest.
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
          a step can also <strong>wait</strong> for the hosts it just touched to be well again
          before the next batch goes out. that is the difference between pacing a dispatch and
          protecting a service: a wave told to reboot answers its task and <em>then</em> goes away,
          so a rollout that only counts returns will take the next slice of the same service down
          behind a tier that has not come back. <code>for = &quot;online&quot;</code> waits for the
          agent to be heard from again after the wave; <code>for = &quot;converged&quot;</code> also
          waits for it to converge with nothing failed. a wave that does not make it inside{' '}
          <code>timeout</code> fails the step, which is the point.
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
    args     = { required = "true" }   # only the hosts that say they need one
    require  = ["upgrade"]
    batch    = "25%"
    wait {
      for     = "converged"           # back, re-enrolled, and converging green
      timeout = "20m"
    }
  }
}`}
        />
        <p>
          <code>required = &quot;true&quot;</code> asks each host at that moment rather than reading
          the <code>reboot_required</code> fact, which is cached for an hour: the wrong freshness
          for a decision taken seconds after an upgrade. <code>konfig jobs cancel</code> stops a
          gated run between waves, and while it is waiting.
        </p>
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
          every fleet function reaches it: <code>ping</code> and <code>command</code> need nothing
          on the host, and <code>converge</code>, <code>package</code>, <code>service</code>,{' '}
          <code>file</code> and <code>query</code> copy an applier binary to the host and run the
          same code an agent runs, so the two transports cannot disagree about what a function
          means:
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
          agentless hosts converge on their own, like agents: the five-minute drift check sweeps
          them, and a git sync that changed anything converges them straight away. one difference
          comes from the transport rather than from a choice: an agent gets a{' '}
          <strong>partial</strong> converge after a sync, because the controlplane remembers the
          state it last sent that agent and can send only what moved, while an ssh host keeps no
          such record and receives its whole rendered state. the applier's own check-then-apply is
          what keeps that cheap: the connection is the expensive part, and a host already in its
          desired state reports unchanged and writes nothing.
        </p>
        <Callout icon={ShieldCheckIcon} variant="security">
          ssh dispatch needs the controlplane to hold <code>KONFIG_SSH_KEY</code> (its private key)
          and <code>KONFIG_SSH_KNOWN_HOSTS</code> (to verify host keys); every function that runs
          the applier - <code>converge</code>, <code>package</code>, <code>service</code>,{' '}
          <code>file</code>, <code>query</code> - additionally needs{' '}
          <code>KONFIG_APPLIER_BINARY</code> matching the host's os/arch. unset, ssh hosts sit out
          those functions (<code>ping</code> and <code>command</code> still run) rather than failing
          them, and with no ssh key at all they are simply not dispatched to and the drift sweep
          skips them entirely rather than logging a failure no operator can act on.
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
          the controlplane requires postgres: <code>DATABASE_URL</code> is mandatory and startup
          fails with one line when it is unset. there used to be a second, in-memory mode for local
          development, and it was removed rather than fixed - every route that mattered went through
          a database that was not there, so authentication was off, the git source could not sync,
          and no configuration could be rendered. a mode that cannot converge a host is not a mode.{' '}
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
          provisioning a host is the same three variables through <code>install.sh</code>, which
          picks the binary for the host's architecture, verifies it against the release's{' '}
          <code>SHA256SUMS</code>, writes <code>/etc/konfig/agent.env</code> at <code>0600</code>{' '}
          and installs a systemd unit. <code>KONFIG_VERSION</code> pins a release rather than taking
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
      KONFIG_NATS_URL='nats://<token>@nats.example.com:4222' \\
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
          converging on a stale commit, <code>konfig_task_dispatch_failures_total</code> rising
          means work is not reaching hosts, and <code>konfig_nats_connected</code> at 0 means none
          of it is. a starter dashboard and those three alerts ship in{' '}
          <code>examples/grafana/</code>.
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
          every route is guarded and everything is org-scoped (agents, profiles, values, modules,
          the file store, the git source, and secrets) belongs to an <strong>organisation</strong>.
          sign in with github, or with a username and password when the deployment configures{' '}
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
          <strong>teams</strong> group members and agents (attach an agent to a team from its
          settings tab) so a large fleet is navigable by who looks after what.
        </p>
        <Callout>
          konfig sends no email, and will not: the link is the invitation and you hand it over
          yourself. an SMTP configuration is a dependency, a deliverability problem and a second
          thing to run, in exchange for saving one paste — and a deployment that cannot reach the
          public internet is a deployment where invitations silently stop arriving. the link is a{' '}
          <strong>credential</strong>, so treat it as one: it works <strong>once</strong>, expires
          after <strong>seven days</strong>, and revoking it from the same page stops it
          immediately. pending invitations stay listed with their link, so closing the tab does not
          lose it.
        </Callout>
        <Callout>teams are organisation, not permission: a role is what gates writes.</Callout>
        <p>
          an agent joins with that org's <strong>agent token</strong>, shown on the organisation
          page, and that token is a <strong>bootstrap credential only</strong>. on first boot an
          agent generates a keypair, exchanges the token once for a credential of its own, and uses
          that from then on: the org token can no longer act as an agent that has enrolled, so
          holding it does not let anyone claim a host already in the fleet and be sent its rendered
          state. revoking one agent (<code>konfig enrolments revoke &lt;agent&gt;</code>) costs
          nothing to the rest, where rotating a shared token would mean redeploying the fleet.
        </p>
        <CodeBlock
          language="bash"
          code={`konfig enrolments                  # who has enrolled
konfig enrolments pending          # waiting for approval
konfig enrolments approve web-01
konfig enrolments revoke web-01    # the host must enrol again`}
        />
        <Callout icon={ShieldCheckIcon} variant="security">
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
        <Callout icon={ShieldCheckIcon} variant="security">
          an entry carries structured context (a selector, a job id, a target count) and
          deliberately never the arguments themselves: a command line or a rendered value can hold a
          secret, and this log is readable by anyone who can read the organisation. entries prune
          with <code>RETENTION_DAYS</code>; ship them elsewhere if you need a longer horizon.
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
konfig run --fact role=web --fact env=prod package traefik
konfig run --fact role=web --batch 25% converge   # in waves, not all at once`}
        />
        <p>
          the functions are <code>ping</code>, <code>command</code>, <code>package</code>,{' '}
          <code>service</code>, <code>file</code>, <code>converge</code>, and <code>query</code>{' '}
          (read-only: <code>disk</code>, <code>memory</code>, <code>load</code>, <code>uptime</code>
          , <code>interfaces</code>, <code>packages</code>): the same set a{' '}
          <a href="#events">reactor</a>, a <a href="#orchestrations">schedule</a>, and an
          orchestration step call. <code>--fact key=value</code> is repeatable and ANDs; a glob
          value uses <code>matches</code>, otherwise <code>equals</code>. results stream live, and{' '}
          <code>--batch</code> (a count or a percent) paces the fan-out rather than reaching every
          matching agent at once. push and preview configuration with <code>apply</code> and{' '}
          <code>test</code>:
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
          the controlplane clones the ref, renders every agent's would-be state with the same code a
          converge uses, and diffs it against the state each one was last sent. nothing is
          dispatched and no agent is contacted, and the org's stored configuration is untouched: a
          plan reads. it exits <strong>1</strong> when the ref would change something, so a merge
          can be gated on somebody reading it - the opposite of <code>test</code>, whose 1 means the
          dry run failed. a host that has never converged has no baseline to compare against and is
          reported as such rather than counted as a change. the report names resources (
          <code>file.nginx_conf changed</code>) and never their contents, so it is safe to paste
          into a pull request even when the change touches a <a href="#secrets">sealed value</a>;
          use <code>test</code> when you want the bodies.
        </p>
        <p>
          the rest mirror the controlplane: <code>agents</code>, <code>state &lt;agent&gt;</code>,
          and <code>jobs</code> inspect the fleet; <code>events</code> tails the live stream;{' '}
          <code>reactors</code>, <code>orchestrations</code> (with <code>run</code> and{' '}
          <code>runs</code>), <code>schedules</code>, and <code>ssh-hosts</code> list{' '}
          <a href="#config-repo">config objects</a> and run workflows; <code>files</code> and{' '}
          <code>git-source</code> manage the store. three commands need no controlplane at all:{' '}
          <code>seal</code> encrypts a <a href="#secrets">secret</a>, and <code>validate</code> and{' '}
          <code>fmt</code> check and format a <a href="#config-repo">config repo</a>.{' '}
          <code>konfig version</code> prints the binary's version, commit, and build date, which is
          what a bug report needs and how a cli/controlplane skew is spotted (the controlplane
          answers the same at <code>/version</code>). run <code>konfig completion bash</code> for
          shell completion.
        </p>
      </>
    ),
  },
]

// Scroll-spy: highlight the section nearest the top of the viewport in the
// table of contents. The bottom rootMargin biases selection toward whatever the
// reader has scrolled to, rather than whatever is merely on screen.
export function View() {
  const [activeId, setActiveId] = useState(sections[0].id)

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
      {/* PageHeader rather than a scale of its own. The title here was
          text-[32px] against the text-xl every other page's title sits at, under
          a border nothing else has, so the reference read as a different product
          - and an arbitrary px size ships no line-height, which is exactly what
          the named --text-* steps exist to carry. The rule stays, because it does
          separate the reference from the chrome above it. */}
      <header className="border-b border-border pb-8">
        <PageHeader
          title="documentation"
          className="mb-0"
          description="how to declare, apply, and target machine configuration with konfig: from a first converge through resources and profiles to secrets, the config repo, fleet automation, and who is allowed to do what."
        />
      </header>

      <div className="mt-10 flex flex-col gap-12 lg:flex-row lg:items-start">
        {/* The contents outrun a short window, and a sticky element clipped by
            the viewport cannot be scrolled to, so it scrolls itself. */}
        <nav
          aria-label="on this page"
          className="lg:sticky lg:top-6 lg:max-h-[calc(100vh-3rem)] lg:w-56 lg:shrink-0 lg:overflow-y-auto"
        >
          <ul>
            {sections.map((s) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
                  // Scroll-spy shows the reader's place visually; name it too, so
                  // it is not colour and weight alone.
                  aria-current={activeId === s.id ? 'location' : undefined}
                  className={cn(
                    'block border-l-2 py-1.5 pl-4 text-ui transition-colors',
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
                className="mb-4 text-lg font-semibold tracking-tight text-foreground"
              >
                <a href={`#${s.id}`} className="group inline-flex w-fit items-center gap-2">
                  {s.title}
                  <Link2Icon
                    aria-hidden
                    className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                  />
                </a>
              </h2>
              {/* Prose rather than the ~500-character variant chain this used to
                  be. Two things it changes beyond the deduplication: h3 is
                  styled, so "consuming the stream yourself" is a subheading
                  again rather than a paragraph in disguise, and the body is
                  primary text - a reference document is the one surface that is
                  nothing but reading, and it was set in the console's secondary
                  colour throughout.
 */}
              <Prose className="space-y-4 leading-7">{s.body}</Prose>
            </section>
          ))}

          <div className="mt-12 border-t border-border pt-6">
            <a
              href="#getting-started"
              className={cn(
                labelClass,
                'inline-flex items-center gap-1.5 font-mono transition-colors hover:text-foreground',
              )}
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
