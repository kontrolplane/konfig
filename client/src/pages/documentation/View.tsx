import { useEffect, useMemo, useState } from 'react'
import type { ComponentType, ReactNode } from 'react'
import {
  ArrowUpIcon,
  CheckIcon,
  CopyIcon,
  InfoIcon,
  Link2Icon,
  ShieldCheckIcon,
} from 'lucide-react'
import type { AgentStatus } from '@/lib/api/types'
import { StatusBadge } from '@/components/StatusBadge'
import { highlightCode, type CodeLanguage } from '@/lib/highlight'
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
  icon?: ComponentType<{ className?: string }>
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
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="text-[13.5px] leading-relaxed text-muted-foreground [&_code]:rounded [&_code]:bg-muted [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[12px] [&_code]:text-foreground [&_strong]:font-semibold [&_strong]:text-foreground">
        {children}
      </div>
    </div>
  )
}

// Code sample as a crafted editor pane: a chrome bar carrying the language and a
// copy affordance, over highlighted tokens (src/lib/highlight.ts; tokens and the
// surface are themed in index.css so they track light/dark).
function CodeBlock({ code, language = 'hcl' }: { code: string; language?: CodeLanguage }) {
  const [copied, setCopied] = useState(false)
  const html = useMemo(() => highlightCode(code), [code])
  return (
    <figure className="overflow-hidden rounded-xl border border-[var(--code-border)] bg-[var(--code)] shadow-sm">
      <figcaption className="flex items-center justify-between border-b border-[var(--code-border)] px-4 py-2">
        <span className="font-mono text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
          {language}
        </span>
        <button
          type="button"
          aria-label="copy code"
          onClick={() => {
            navigator.clipboard?.writeText(code)
            setCopied(true)
            setTimeout(() => setCopied(false), 1400)
          }}
          className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          {copied ? 'copied' : 'copy'}
        </button>
      </figcaption>
      <pre className="overflow-x-auto px-4 py-3.5 text-[12.5px] leading-6">
        <code className={`language-${language}`} dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </figure>
  )
}

// One row of the agent status reference: the real status badge beside its
// meaning, so the docs match exactly what the rest of the app renders.
function StatusRow({ status, children }: { status: AgentStatus; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="w-28 shrink-0">
        <StatusBadge status={status} />
      </span>
      <span className="text-[13px] leading-relaxed text-muted-foreground">{children}</span>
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
  require = ["package.traefik"]
}

service "traefik" {
  ensure = "running"
  watch  = ["file.traefik-config"]   # restart when the config changes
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
          resources order a converge and react to change through requisites: <code>require</code>{' '}
          runs a resource after the named ones, <code>watch</code> additionally refreshes a service
          when a watched resource changed, and <code>onchanges</code> runs a resource only when a
          named resource changed.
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
            (apk/apt/dnf/yum, auto-detected).
          </li>
          <li>
            <strong>service</strong>: running or stopped via the host's init system
            (systemd/openrc/sysv).
          </li>
          <li>
            <strong>cmd</strong>: the escape hatch: run a command, made idempotent with a{' '}
            <code>creates</code>, <code>unless</code>, or <code>onlyif</code> guard.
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
  repo = "https://github.com/acme/app.git"
  path = "/opt/app/src"
  rev  = "v1.4.0"   # branch, tag, or sha
}`}
        />
        <CodeBlock
          code={`cmd "bootstrap" {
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
            <strong>onchanges</strong>: run this resource only when a named resource changed.
          </li>
        </ul>
        <CodeBlock
          code={`package "traefik" { ensure = "present" }

file "traefik-config" {
  path    = "/etc/traefik/traefik.yml"
  content = "log:\\n  level: INFO"
  require = ["package.traefik"]     # write config after the package is present
}

service "traefik" {
  ensure = "running"
  watch  = ["file.traefik-config"]  # restart traefik when its config changed
}`}
        />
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
            <strong>profiles</strong>: a named document with a <strong>selector</strong> that
            matches agents by their facts. at converge time the controlplane renders and merges
            every matching profile in priority order, then layers the agent's manual{' '}
            <code>apply</code> on top.
          </li>
          <li>
            <strong>values</strong>: org-scoped data targeted by a selector exactly like a profile,
            but carrying a key/value <code>data</code> map instead of resources. merged data is
            exposed to documents as <code>value.&lt;key&gt;</code>, keeping the data a machine
            renders with separate from the config.
          </li>
          <li>
            <strong>modules</strong>: reusable, parameterised documents. a profile <em>includes</em>{' '}
            a module with <code>args</code>; it renders with the agent's facts, <code>value</code>,
            and a <code>params.&lt;name&gt;</code> map, expanding before the profile's own document.
          </li>
        </ul>
        <p>
          a selector is a list of requirements that must all hold (an empty list targets every
          agent). operators are <code>equals</code>/<code>not_equals</code>, <code>matches</code>{' '}
          (glob), <code>in</code>, and <code>exists</code>:
        </p>
        <CodeBlock
          language="json"
          code={`{
  "name": "web servers",
  "priority": 10,
  "format": "hcl",
  "selector": {
    "requirements": [
      { "fact": "role", "operator": "equals", "value": "web" }
    ]
  },
  "document": "package \\"traefik\\" { ensure = \\"present\\" }"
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
    id: 'file-store',
    title: 'file store & git source',
    body: (
      <>
        <p>
          instead of pasting a file's body into a <code>file</code> resource, upload it once to the
          org <strong>file store</strong> and reference it by name with{' '}
          <code>source = "konfig://&lt;name&gt;"</code>:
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
          caches it: an unchanged converge transfers nothing. sourced files are served{' '}
          <strong>verbatim</strong>; when a file needs host-specific values, put them in an inline{' '}
          <code>content</code> with <code>${'{...}'}</code> instead.
        </p>
        <p>
          point an organisation at a git repository and the controlplane syncs the repo's{' '}
          <code>files/</code> directory into the store on a poll, so artifacts are pr-reviewed
          rather than pushed by hand:
        </p>
        <CodeBlock
          language="bash"
          code={`konfig git-source set https://github.com/acme/config.git main
konfig git-source sync        # trigger now, or wait for the poll loop
konfig git-source             # show status (last sha, last sync, errors)`}
        />
        <Callout>
          the git sync is additive and <code>files/</code>-only: removed files are not pruned, and
          profiles and modules are not synced (they carry selectors and parameters that need a
          manifest format).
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
        <div className="space-y-2.5">
          <StatusRow status="online">connected to the controlplane and converging.</StatusRow>
          <StatusRow status="unreachable">
            enrolled but not currently answering over nats.
          </StatusRow>
          <StatusRow status="offline">
            not connected; desired state is re-issued on reconnect.
          </StatusRow>
        </div>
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
          the remaining commands mirror the api: <code>agents</code>,{' '}
          <code>state &lt;agent&gt;</code>, <code>jobs</code>, <code>files</code>, and{' '}
          <code>git-source</code>. run <code>konfig completion bash</code> for shell completion.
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
          <span className="h-px w-6 bg-border" />
          guide
        </div>
        <h1 className="mt-3 text-[32px] font-semibold leading-none tracking-tight text-foreground">
          documentation
        </h1>
        <p className="mt-4 max-w-2xl text-[15px] leading-7 text-muted-foreground">
          how to declare, apply, and target machine configuration with konfig, from your first
          converge through resources, profiles, the file store, and the cli.
        </p>
        <div className="mt-5 flex items-center gap-2.5 font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
          <span>declarative</span>
          <span className="h-3 w-px bg-border" />
          <span>hcl</span>
          <span className="h-3 w-px bg-border" />
          <span>nats</span>
          <span className="h-3 w-px bg-border" />
          <span>idempotent</span>
        </div>
      </header>

      <div className="mt-10 flex flex-col gap-12 lg:flex-row lg:items-start">
        <nav className="lg:sticky lg:top-6 lg:w-56 lg:shrink-0">
          <p className="mb-4 font-mono text-[10px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            on this page
          </p>
          <ul>
            {sections.map((s) => (
              <li key={s.id}>
                <a
                  href={`#${s.id}`}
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

        <div className="min-w-0 flex-1">
          {sections.map((s) => (
            <section
              key={s.id}
              id={s.id}
              className="scroll-mt-8 border-t border-border pt-12 first:border-t-0 first:pt-0"
            >
              <a href={`#${s.id}`} className="group mb-4 flex w-fit items-center gap-2">
                <h2 className="text-[22px] font-semibold tracking-tight text-foreground">
                  {s.title}
                </h2>
                <Link2Icon className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
              </a>
              <div className="space-y-4 text-[14px] leading-7 text-muted-foreground [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:decoration-border [&_a]:underline-offset-4 hover:[&_a]:decoration-foreground [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[12.5px] [&_:not(pre)>code]:text-foreground [&_li]:relative [&_li]:pl-5 [&_li]:before:absolute [&_li]:before:left-0.5 [&_li]:before:top-[0.7em] [&_li]:before:size-[5px] [&_li]:before:rounded-full [&_li]:before:bg-muted-foreground/60 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:space-y-2.5 [&_ul]:pl-0">
                {s.body}
              </div>
            </section>
          ))}

          <div className="mt-12 border-t border-border pt-6">
            <a
              href="#getting-started"
              className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground"
            >
              <ArrowUpIcon className="size-3.5" />
              back to top
            </a>
          </div>
        </div>
      </div>
    </div>
  )
}
