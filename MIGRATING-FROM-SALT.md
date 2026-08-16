# migrating from salt

salt is konfig's design inspiration. The things a salt shop says are hardest to
replace when they leave — beacons, the reactor, event-driven automation, and fast
at-scale remote execution — are exactly the four konfig has and that ansible
structurally does not.

So the gap is not concepts. It is that a salt shop has thousands of lines of SLS
and pillar and no path across. This document is the map: what each salt concept
is called here, what is genuinely missing, and what konfig deliberately does not
have.

It is honest about the second and third parts. A migration guide that lists only
the equivalences is a sales page, and you will find the holes on day two anyway.

## the map

| salt | konfig | notes |
| --- | --- | --- |
| grain | fact | reported by the agent; `hostname`, `os`, `arch` are built in and cannot be overridden, so they cannot be spoofed |
| pillar | `value` | org-scoped data targeted by a selector, exposed to documents as `value.<key>` |
| SLS state file | a **document**: HCL declaring resources | one file per profile or module, referenced from the manifest |
| `top.sls` | `konfig.hcl` | the manifest: which documents apply to which hosts |
| matcher (`-G 'role:web'`) | **selector** | a list of `requirement` blocks over facts |
| compound matcher | selector with several requirements | they AND; there is no OR, see below |
| requisites (`require`, `watch`, `onchanges`) | the same words | plus `on_fail`, which salt spells `onfail` |
| `check_cmd` | `validate` on a `file` | run against the candidate before it replaces the destination |
| `creates` / `unless` / `onlyif` | the same, on **every** resource | salt puts them everywhere; so does konfig now |
| beacon | `beacon` resource | `file`, `service`, `disk`; edge-triggered |
| reactor | `reactor` block | matches an event, runs a converge, a function, or a webhook |
| orchestrate | `orchestration` block | ordered multi-agent steps with `require` and batching |
| schedule | `schedule` block | standard 5-field cron |
| `salt-key` | agent enrolment + identity | an agent keypair and a per-agent credential; `konfig enrolments` |
| `salt '*' cmd.run` | `konfig run --fact ... command '...'` | fans out over NATS in parallel |
| `salt-ssh` | `ssh_host` blocks | agentless hosts join the same selectors and fan-outs |
| jinja in SLS | HCL interpolation | `${hostname}`, `${value.env}`, `${params.port}` — see the boundary below |
| `file.managed` | `file` | inline `content`, or `source = "konfig://name"` from the file store |
| `pkg.installed` | `package` | optionally pinned with `version` |
| `service.running` | `service` | plus `enabled` for boot persistence, converged separately |
| `cmd.run` | `command` | with the guards above |
| `user.present` / `group.present` | `user` / `group` | `authorized_keys` covers salt's `ssh_auth` |
| `cron.present` | `cron` | |
| `git.latest` | `git` | plus `force_reset`, off by default |
| `archive.extracted` | `archive` | sha256-verified, zip-slip guarded |
| `mount.mounted`, `sysctl.present`, `kmod.present` | `mount`, `sysctl`, `kernel_module` | runtime state; no fstab/sysctl.d persistence yet |
| `file.line` / `file.blockreplace` | `line_in_file` / `block_in_file` | |
| gpg-encrypted pillar | `konfig seal` → `ENC[...]` | sealed to the org's public key, safe to commit |

## what has no equivalent

Named plainly, because you will hit these:

- **returners.** konfig has no returner registry. The event stream is the
  supported exit: point a JetStream consumer at `events.>`. A reactor `webhook`
  covers the common "tell something else" case.
- **the mine.** No cross-host data sharing at render time. A host cannot ask what
  another host's IP is. Values and facts are the substitutes, and neither is a
  mine.
- **engines, proxy minions, syndic.** None of these exist. A syndic-shaped fleet
  (thousands of hosts behind regional masters) has no konfig answer today.
- **several hundred execution modules.** konfig has **seven** fleet functions:
  `ping`, `command`, `package`, `service`, `file`, `converge`, and `query` (the
  read-only one: `disk`, `memory`, `load`, `uptime`, `interfaces`, grouped across
  the fleet rather than listed per host). Anything else salt reaches an execution
  module for, konfig reaches `command` for. This is the biggest day-two
  difference and the one worth sizing before you commit.
- **OR in a selector.** Requirements AND. `in` covers "one of these values for
  one fact"; there is no way to say "role is web OR env is staging". Two profiles
  are the workaround, and merging is by priority.
- **jinja loops and arbitrary python.** See below.

## the hard boundary: jinja

konfig's HCL is evaluated natively with facts, values and module params as
variables, so interpolation and simple conditionals translate. What does not:

- `{% for %}` loops generating N resources
- arbitrary python in `{% set %}` or a custom module
- `salt['...']()` execution-module calls at render time

A loop over a list is usually a **module** included several times with different
`args`, which is more verbose and considerably easier to read six months later. A
render-time module call usually becomes a fact, or a value, or moves into the
resource itself.

Where none of that fits, the honest answer is that the state gets rewritten by
hand. That is why the importer classifies rather than pretending.

## what konfig deliberately does not have

Not gaps — decisions, so you can argue with them:

- **no firewall resource.** nftables, firewalld and ufw are three incompatible
  models; a rendered ruleset `file` plus a `service` reload is the better
  abstraction, and the example repo demonstrates it.
- **no container resource.** systemd unit authoring is the answer, and containers
  follow on any modern host.
- **no `host`, `ssh_known_hosts` or `sudoers` resources.** `block_in_file` serves
  these; what `sudoers` actually needed was `validate`, which it now has.
- **no structured file editing** (salt's `augeas`, `ini_manage`). A rendered file
  is the better abstraction for the same reason.
- **no runtime SLS compatibility.** The importer is a one-time translation at
  author time. The converge path never learns to speak YAML.

## sizing the move

Before committing, the two numbers worth having:

1. **How much of your tree is the fifteen resource types above?** In most real
   state trees it is the overwhelming majority.
2. **How much of it is jinja doing something HCL cannot?** That is the part that
   gets rewritten rather than translated.

`konfig import salt` answers both: it translates what it can and classifies every
file as translated, translated-with-stubs, or needs-rewrite, rather than emitting
something that looks complete and is not.

## the order to do it in

1. Stand up a controlplane and enrol one host. Nothing is migrated yet.
2. `konfig import salt -d /srv/salt` into a scratch config repo.
3. `konfig validate` and `konfig fmt` it, and read the stubs it left.
4. Point a git source at it and converge **one** host, with `konfig test` first.
5. Move a tier at a time, using facts to target what has moved.

The dry run is the safety rail throughout: `konfig test` reports what would
change, per resource, with a diff for any file whose body differs, and writes
nothing.

## a worked migration

A small tree, taken end to end with the real output of every command. It is
deliberately not a clean tree: it has a loop, a state konfig has no answer for,
and a `salt://` artifact, because those are what a migration actually runs into.

### the tree

```
salt/
  top.sls              # targeting
  nginx/init.sls       # pkg + service + file, with requisites
  motd.sls             # jinja interpolation, a user, a cron
  loop.sls             # a jinja for-loop
  exotic.sls           # selinux and firewalld
```

### 1. size it

`-o` is not passed, so nothing is written. The first thing worth having is the
number, not a directory of files:

```
$ konfig import salt -d ./salt -v
FILE            RESULT                 NOTES
loop.sls        needs-rewrite          jinja control flow (loops, conditionals or assignments) has no HCL equivalent; a loop is usually a module included several times with different args
top.sls         needs-rewrite          top.sls is salt's targeting map: in konfig it becomes `profile` blocks in konfig.hcl with `requirement` selectors over facts, which is a decision rather than a translation
exotic.sls      translated-with-stubs  selinux-policy: no konfig equivalent for selinux.module (+1 more)
motd.sls        translated
nginx/init.sls  translated             copy salt://nginx/files/nginx.conf into files/nginx/files/nginx.conf (a salt:// source becomes a konfig:// file-store artifact)

5 file(s): 2 translated, 1 with stubs, 2 need a rewrite
7 konfig resource(s) produced
```

Two files translate, one needs stubs filled in, two need a human. That is the
size of the migration, and it took one command.

### 2. write it

```
$ konfig import salt -d ./salt -o ./config
```

`nginx/init.sls` becomes `nginx/init.hcl`:

```hcl
# konfig import: this file needs attention.
#   - copy salt://nginx/files/nginx.conf into files/nginx/files/nginx.conf (a salt:// source becomes a konfig:// file-store artifact)

package "nginx" {
  ensure  = "present"
  version = "1.24.0"
}

service "nginx" {
  ensure  = "running"
  enabled = true
  require = [package.nginx]
  watch   = [file.etc_nginx_nginx_conf]
}

file "etc_nginx_nginx_conf" {
  path    = "/etc/nginx/nginx.conf"
  source  = "konfig://nginx/files/nginx.conf"
  mode    = "644"
  owner   = "root"
  require = [package.nginx]
}
```

Note what happened to the name. salt labels that file state by its path, and
`file "/etc/nginx/nginx.conf"` is not an identifier — its requisite reference
would not parse. The label is made (`etc_nginx_nginx_conf`) and the path kept in
the field, and `watch` points at the label that exists.

`motd.sls` shows the jinja that does translate:

```hcl
file "etc_motd" {
  path    = "/etc/motd"
  content = "welcome to ${host} in ${value.env}"
  mode    = "644"
}
```

A grain became a fact; pillar became a value.

### 3. read what it could not do

`exotic.hcl` names what it dropped rather than dropping it:

```hcl
# konfig import: this file needs attention.
#   - selinux-policy: no konfig equivalent for selinux.module
#   - firewall: no konfig equivalent for firewalld.present

# TODO: selinux-policy (selinux.module) has no konfig equivalent.
# konfig's escape hatch is a `command` resource with a creates/unless/only_if guard.
```

`loop.hcl` keeps the original intact, commented, so nothing is lost:

```hcl
# loop.sls could not be translated automatically.
# The original follows; rewrite it as konfig resources.
#
# {% for site in pillar['sites'] %}
# {{ site }}-config:
```

That loop becomes a **module** included once per site, with `args`.

### 4. check it

```
$ konfig fmt -d ./config -check
formatted: 5 file(s) already canonical

$ konfig validate -d ./config
problem: profile "web": file "etc_nginx_nginx_conf" references konfig://nginx/files/nginx.conf but files/nginx/files/nginx.conf is missing
```

The output is canonical HCL, and validate's one complaint is the artifact the
importer told you to copy. Copy it into `files/`, and validate passes.

### 5. converge one host

Point a git source at the repo, then preview before applying:

```
$ konfig test --agent web-01
```

The dry run reports what would change per resource, with a diff for any file
whose body differs, and writes nothing. When it reads right, converge one host,
then a tier, using facts to target what has moved.

The pitch is not that this is automatic. It is that after one command you know
exactly what is left to do.
