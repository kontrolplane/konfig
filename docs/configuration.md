# configuration & resources

A konfig configuration is an **HCL** document that lists *resources*: the things a machine should have, like a file, a package, or a running service. The agent *converges* to it: it checks each resource, then changes only what is wrong. So applying the same document twice is safe.

Each block is Docker-bake-style and evaluated natively by HCL.

Apply a document to one agent with `POST /agents/{id}/apply`, or attach it to a [profile](profiles-values-modules.md) to target many agents by their facts. Every resource is *idempotent*: applying it again when nothing has changed does nothing, and the report says `unchanged`.

## a first document

```hcl
package "traefik" {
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
}
```

Multiline file content uses an HCL **heredoc**. The `<<-EOT` form strips the leading indentation, so the block can line up with the rest of the document. [Variables](#variables) interpolate inside a heredoc just like in any other string.

## variables

A *variable* lets you drop a fact or value into a string with `${...}`. For example, `content = "host ${hostname}"` writes the machine's hostname into the file.

These are exposed as HCL variables:

- Agent facts: `hostname`, `os`, `arch`, `cpus`, `distro`, `distro_version`, `kernel`, `package_manager` (apt-get/apk/dnf/yum), `init` (systemctl/rc-service/service), plus `agent_id` and `name`.
- Any matched [`value`](profiles-values-modules.md) data.

A document interpolates them with HCL's own `${...}` syntax:

```hcl
file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig on ${hostname} (${os}/${arch}), env ${value.env}\n"
}
```

Operator-supplied variables can be passed alongside facts as a JSON object in the `?vars=` query parameter. They win on a name clash. Referencing a fact or value key that isn't set is an error, so target such config with a [selector](profiles-values-modules.md) that only matches agents where it applies.

Because `${...}` is HCL interpolation, a **literal** `${` in file content (a shell `${VAR}`, a systemd `${X}`) must be escaped as `$${`:

```hcl
file "env" {
  path    = "/etc/profile.d/app.sh"
  content = "export CACHE=$${XDG_CACHE_HOME}/app"   # literal ${...}, not interpolated
}
```

## requisites

A *requisite* is a relationship between resources: it sets the order of a converge and reacts to change. Resources reference each other by id (`<type>.<name>`). A converge runs as a single ordered state run.

| Requisite | Effect |
|-----------|--------|
| `require` | Do X before Y: run this resource after the named ones, and skip it if any failed. |
| `watch` | If X changed, act on Y: order like `require`, and additionally refresh a service (restart it) when a watched resource changed. |
| `on_changes` | Run this resource only when a named resource changed. |

```hcl
file "traefik_config" {
  path    = "/etc/traefik/traefik.yml"
  content = "log:\n  level: INFO\n"
}

service "traefik" {
  ensure = "running"
  watch  = [file.traefik_config]   # restart traefik when its config changed
}
```

The report names each resource's outcome, e.g. `service.traefik: restarted (watch)`.

### referencing a resource

A requisite **names** the resource it depends on, the way the examples on this
page do. Quoting the id (`require = ["package.nftables"]`) means exactly the
same thing and keeps working, so nothing written before this needs changing:

```hcl
service "nftables" {
  ensure  = "running"
  require = [package.nftables, file.nftables_ruleset]
  watch   = [file.nftables_ruleset]
}
```

Prefer the reference. It is checked as the document is parsed, so a typo fails with
*"This object does not have an attribute named ngnix"* pointing at the line,
instead of a dangling id an agent discovers at converge. A resource whose name is
not a bare identifier - a `mount` is labelled by its mount point - is reached with
index syntax: `require = [mount["/srv/backups"]]`.

### naming

Name resources with `underscores`, like the resource types themselves
(`line_in_file`, `kernel_module`). Dashes parse fine - HCL allows them in
identifiers, so `file.my-config` is valid - but underscores keep a declaration
internally consistent and read the same in every position, including as a
`value.<key>` or `params.<name>`.

The exception is a name that belongs to something outside konfig. For `package`,
`service`, `user`, `group`, `kernel_module`, `sysctl`, and `mount`, the label
*is* the name passed to the host, so it has to be spelled the way the host spells
it: `package "ca-certificates"`, `service "node_exporter"`, `mount "/srv/backups"`.
The same goes for a label mirroring an upstream project. Everywhere else the name
is konfig's own, so use underscores.

The same works in `konfig.hcl`, where a schedule names the orchestration it runs:

```hcl
schedule "weekly_rollout" {
  cron          = "0 4 * * 0"
  orchestration = orchestration.rolling_deploy
}
```

## resource reference

Every resource is labelled by name and converged idempotently. `ensure` selects the target state where applicable. Each entry below says what the resource does in one sentence, then shows an example.

### `file`

Manage a file, directory, symlink, or its absence.

| Field | Notes |
|-------|-------|
| `path` | Target path (required). |
| `content` | File body, or the link target for a symlink. |
| `source` | Pull content from the file store: `"konfig://<name>"`. See [file store](file-store.md). |
| `ensure` | `file` (default), `directory`, `symlink`, `absent`. |
| `mode` | Octal, e.g. `"0644"`. |
| `owner`, `group` | Ownership (checked during drift). |
| `recurse` | Apply mode/ownership to a directory's contents. |

```hcl
file "traefik_dir" {
  path   = "/etc/traefik"
  ensure = "directory"
  mode   = "0755"
}
```

### `package`

Install or remove a package via the host's package manager (apk/apt/dnf/yum, auto-detected).

| Field | Notes |
|-------|-------|
| `ensure` | `present` (default) or `absent`. |
| `version` | Pin the package to this version. Omit for "any version", which installs whatever the host's mirror offers and never notices it moving. |

```hcl
package "traefik" { ensure = "present" }   # or "absent"

package "nginx" {
  version = "1.24.0"                      # pinned: an out-of-band upgrade is drift
}
```

A pinned package is checked on every converge like any other resource, so an
upgrade someone applied by hand is reported and converged back. Write the version
the way the host's package manager writes it, for the same reason a `service`
label is the host's name (see [naming](#naming)): konfig passes it to
apt/apk/dnf rather than inventing a version grammar. The release suffix and a
dpkg epoch are the packager's, not yours, so a declared `1.24.0` is satisfied by
an installed `1.24.0-1~deb12u1`, and `2.4.1` by `1:2.4.1-3`. If a pin cannot be
satisfied at all - the mirror has dropped that build, or the version is spelled
differently - the resource **fails** with both strings rather than reinstalling on
every converge forever.

### `service`

Keep a service running or stopped via the host's init system (systemd/OpenRC/SysV, auto-detected), and keep its boot persistence where you declared it.

| Field | Notes |
|-------|-------|
| `ensure` | `running` (default) or `stopped`: the state right now. |
| `enabled` | Whether the service starts at boot. Unset derives it from `ensure`: `running` expects it back after a reboot, `stopped` says nothing about boot. |

```hcl
service "traefik" { ensure = "running" }   # running, and enabled at boot

service "nginx" {
  ensure  = "running"
  enabled = false                         # running now, gone after a reboot
}

service "backup.timer" {
  ensure  = "stopped"
  enabled = true                          # armed for boot without starting it now
}
```

Running and enabled are two separate facts about a host, so konfig converges them
separately: `systemctl disable nginx` on a running host is drift, and the next
converge reports `enabled` and puts it back. A unit that cannot be enabled at all
is not treated as drift - a systemd unit with no `[Install]` section (`static`)
counts as satisfied, since it is available whenever something pulls it in. An
explicit `enabled` on a host that cannot express boot persistence (a SysV host, a
masked unit) **fails** the resource, because a declaration that silently does
nothing is worse than one that says it cannot be honoured.

> `service` needs the host's init system (systemd, OpenRC, or the SysV `service` command) with the named service defined. A bare container usually has nothing to manage, so run the agent on a real host (or ship an init script, as the [self-healing demonstration](demonstration.md) does) to converge `service` resources. `package` and `file` need no init system.

### `command`

The escape hatch: run a command, made idempotent with a guard.

| Field | Notes |
|-------|-------|
| `run` | The command (required). |
| `creates` | Skip if this path already exists. |
| `unless` | Skip if this guard command exits 0. |
| `only_if` | Run only if this guard command exits 0. |

```hcl
command "bootstrap" {
  run     = "/opt/bootstrap.sh"
  creates = "/opt/.bootstrapped"
}
```

### `user` / `group`

Manage a system user or group.

```hcl
group "web" { ensure = "present"; gid = "1500" }

user "traefik" {
  ensure          = "present"
  uid             = "1500"
  gid             = "1500"
  shell           = "/usr/sbin/nologin"
  home            = "/var/lib/traefik"
  authorized_keys = ["ssh-ed25519 AAAA... ops@konfig"]
}
```

### `cron`

Manage a crontab entry, keyed by name and tagged with a marker comment.

```hcl
cron "backup" {
  ensure   = "present"
  command  = "/usr/local/bin/backup.sh"
  schedule = "0 3 * * *"
  user     = "root"
}
```

konfig only owns the entry carrying its marker; everything else in the crontab is preserved. A crontab that cannot be *read* (a denied spool, no `crontab` binary, a user that does not exist) fails the resource instead of being treated as an empty crontab, because writing back what was read would delete every unmanaged entry.

### `git`

Clone a repository to a path and keep it at a revision.

| Field | Notes |
|-------|-------|
| `repository` | Clone URL (required). |
| `path` | Working tree (required). |
| `revision` | Branch, tag, or sha; default is remote HEAD. |
| `force_reset` | `git reset --hard` before checkout, discarding local modifications to tracked files. Default `false`. |

```hcl
git "app" {
  repository = "https://github.com/acme/app.git"
  path = "/opt/app"
  revision = "v1.4.0"   # branch, tag, or sha; default is remote HEAD
}
```

Without `force_reset`, a tracked file edited on the host - a hotfix applied by hand during an incident - makes `checkout` refuse, and the resource then fails on every converge until someone cleans the tree by hand. With it, the edit is discarded and the declared revision wins; the report reads `reset` even when HEAD did not move, so throwing work away is never silent. Untracked files are left alone.

### `archive`

Fetch a tarball, verify its checksum, and extract it (zip-slip guarded).

| Field | Notes |
|-------|-------|
| `source` | `http(s)` URL of the tarball (required). |
| `path` | Extraction directory (required). |
| `sha256` | Expected digest; also the version marker (see below). |
| `creates` | Skip the extraction when this path already exists. |

```hcl
archive "traefik_bin" {
  source  = "https://github.com/traefik/traefik/releases/download/v3.0.0/traefik_v3.0.0_linux_amd64.tar.gz"
  path    = "/opt/traefik"
  sha256  = "..."
  creates = "/opt/traefik/traefik"
}
```

A successful extraction leaves a stamp file (`.konfig-archive-<name>`) in `path` recording the digest it came from, so changing `sha256` for a new release re-extracts rather than converging as `unchanged` forever - a populated directory alone cannot tell last month's version from this one. With no `sha256` declared there is nothing to compare, and the destination's presence remains the only guard.

### `sysctl` / `mount` / `kernel_module`

Manage runtime kernel and mount state.

```hcl
sysctl "net.ipv4.ip_forward" { value = "1" }

mount "/mnt/data" {
  device  = "/dev/sdb1"
  fs_type  = "ext4"
  options = "defaults"
  ensure  = "mounted"   # or "unmounted"
}

kernel_module "br_netfilter" { ensure = "present" }   # or "absent"
```

### `line_in_file` / `block_in_file`

Manage a single line, or a marked block, inside an existing file, in place.

| Field | Notes |
|-------|-------|
| `path` | Target file (required). |
| `line` | The line to ensure. Required, except for a removal expressed by `regexp` alone. |
| `regexp` | Pattern selecting the line this resource owns ([Go regexp](https://pkg.go.dev/regexp/syntax)). With it, a matching line is rewritten in place; without it the match is literal. |
| `after` | Insert after the first line matching this pattern, when nothing matched. |
| `before` | Insert before the first line matching this pattern, when nothing matched. |
| `ensure` | `present` (default) or `absent`. |

```hcl
line_in_file "forwarding" {
  path   = "/etc/sysctl.conf"
  line   = "net.ipv4.ip_forward = 1"
  ensure = "present"
}

# Replace whatever the file says, rather than appending a second directive.
line_in_file "permit_root_login" {
  path   = "/etc/ssh/sshd_config"
  line   = "PermitRootLogin no"
  regexp = "^\\s*#?\\s*PermitRootLogin"
}

# Removal by pattern: drop the directive whatever its value.
line_in_file "drop_password_auth" {
  path   = "/etc/ssh/sshd_config"
  regexp = "^\\s*PasswordAuthentication"
  ensure = "absent"
}

block_in_file "traefik_hosts" {
  path   = "/etc/hosts"
  marker = "traefik"
  block  = "10.0.0.10 traefik.internal\n"
  ensure = "present"
}
```

`regexp` is what makes `line_in_file` safe on a directive-style config. Without it the match is literal, so declaring `PermitRootLogin no` against a file that says `PermitRootLogin yes` *appends* a second directive - and sshd honours the first, leaving the host at the opposite of the declaration while the converge reports success. With it, the first match is rewritten in place and any further match is dropped, so exactly one directive survives. When nothing matches, the line is inserted at the `after`/`before` anchor (falling back to the end of the file if the anchor is not found either); use at most one anchor. An invalid pattern fails at `konfig validate`, not on the fleet.

> Existing documents are unaffected: with no `regexp`, matching stays literal and append-only, exactly as before.

### `beacon`

A *beacon* is an agent-side watcher that emits a [fleet event](events.md) when something changes (a file, a service, or disk usage). Beacons are not converged like resources; they configure what the agent watches. `interval` (seconds, default 10) sets the poll cadence.

```hcl
beacon "traefik_down" {
  type     = "service"
  service  = "traefik"
  interval = 1
}

beacon "config_changed" {
  type = "file"
  path = "/etc/traefik/traefik.yml"
}

beacon "root_disk" {
  type       = "disk"
  mount_point = "/"
  threshold  = 90
}
```

See [beacons](events.md#beacons) for the event each type emits.

## desired state, drift, and dry-run

An applied document becomes the agent's **desired state**: persisted, re-issued on reconnect, and re-converged periodically to repair drift.

- Inspect it: `GET /agents/{id}/state`.
- Preview a converge without writing: `POST /agents/{id}/test` (one agent) or `POST /profiles/{id}/test` (every matching online agent) reports what *would* change.

See the [http api reference](api.md) for the full endpoint list.
