# Configuration & resources

A konfig configuration is a declarative **HCL** document listing resources an agent should converge to: Docker-bake-style blocks, evaluated natively by HCL.

Apply a document to one agent with `POST /agents/{id}/apply`, or attach it to a [profile](profiles-values-modules.md) to target many agents by their facts. Every resource is converged idempotently: re-applying reports `unchanged`.

## A first document

```hcl
package "traefik" {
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
}
```

Multiline file content uses an HCL **heredoc**. The `<<-EOT` form strips the leading indentation, so the block can line up with the rest of the document; [variables](#variables) interpolate inside a heredoc just like any other string.

## Variables

Agent facts: `hostname`, `os`, `arch`, plus `agent_id` and `name`: and any matched [`value`](profiles-values-modules.md) data are exposed as HCL variables, so a document interpolates them with HCL's own `${...}` syntax:

```hcl
file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig on ${hostname} (${os}/${arch}), env ${value.env}\n"
}
```

Operator-supplied variables can be passed alongside facts as a JSON object in the `?vars=` query parameter; they win on a name clash. Referencing a fact or value key that isn't set is an error, so target such config with a [selector](profiles-values-modules.md) that only matches agents where it applies.

Because `${...}` is HCL interpolation, a **literal** `${` in file content: a shell `${VAR}`, a systemd `${X}`: must be escaped as `$${`:

```hcl
file "env" {
  path    = "/etc/profile.d/app.sh"
  content = "export CACHE=$${XDG_CACHE_HOME}/app"   # literal ${...}, not interpolated
}
```

## Requisites

Resources reference each other by id (`<type>.<name>`) to order a converge and react to change. A converge runs as a single ordered state run.

| Requisite | Effect |
|-----------|--------|
| `require` | Run this resource after the named ones; skip it if any failed. |
| `watch` | Order like `require`, and additionally refresh a service (restart it) when a watched resource changed. |
| `onchanges` | Run this resource only when a named resource changed. |

```hcl
service "traefik" {
  ensure = "running"
  watch  = ["file.traefik-config"]   # restart traefik when its config changed
}
```

The report names each resource's outcome, e.g. `service.traefik: restarted (watch)`.

## Resource reference

Every resource is labelled by name and converged idempotently. `ensure` selects the target state where applicable.

### `file`

Manage a file, directory, symlink, or absence.

| Field | Notes |
|-------|-------|
| `path` | Target path (required). |
| `content` | File body, or the link target for a symlink. |
| `source` | Pull content from the file store: `"konfig://<name>"`. See [File store](file-store.md). |
| `ensure` | `file` (default), `directory`, `symlink`, `absent`. |
| `mode` | Octal, e.g. `"0644"`. |
| `owner`, `group` | Ownership (checked during drift). |
| `recurse` | Apply mode/ownership to a directory's contents. |

```hcl
file "traefik-dir" {
  path   = "/etc/traefik"
  ensure = "directory"
  mode   = "0755"
}
```

### `package`

Present or absent, via the host's package manager (apk/apt/dnf/yum, auto-detected).

```hcl
package "traefik" { ensure = "present" }   # or "absent"
```

### `service`

Running or stopped, via the host's init system (systemd/OpenRC/SysV, auto-detected).

```hcl
service "traefik" { ensure = "running" }   # or "stopped"
```

> Needs a real init system on the host. The bundled demo agent runs in an Alpine container with no init, so `service` resources report `failed (no init system on PATH …)` there even though `package`/`file` converge fine — run the agent on a systemd/OpenRC host to manage services.

### `cmd`

The escape hatch: run a command, made idempotent with a guard.

| Field | Notes |
|-------|-------|
| `run` | The command (required). |
| `creates` | Skip if this path already exists. |
| `unless` | Skip if this guard command exits 0. |
| `onlyif` | Run only if this guard command exits 0. |

```hcl
cmd "bootstrap" {
  run     = "/opt/bootstrap.sh"
  creates = "/opt/.bootstrapped"
}
```

### `user` / `group`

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

A managed crontab entry, keyed by name and tagged with a marker comment.

```hcl
cron "backup" {
  ensure   = "present"
  command  = "/usr/local/bin/backup.sh"
  schedule = "0 3 * * *"
  user     = "root"
}
```

### `git`

Clone a repository to a path and keep it at a revision.

```hcl
git "app" {
  repo = "https://github.com/acme/app.git"
  path = "/opt/app"
  rev  = "v1.4.0"   # branch, tag, or sha; default is remote HEAD
}
```

### `archive`

Fetch a tarball, verify its checksum, and extract it (zip-slip guarded).

```hcl
archive "traefik-bin" {
  source  = "https://github.com/traefik/traefik/releases/download/v3.0.0/traefik_v3.0.0_linux_amd64.tar.gz"
  path    = "/opt/traefik"
  sha256  = "..."
  creates = "/opt/traefik/traefik"
}
```

### `sysctl` / `mount` / `kernel_module`

Runtime kernel and mount state.

```hcl
sysctl "net.ipv4.ip_forward" { value = "1" }

mount "/mnt/data" {
  device  = "/dev/sdb1"
  fstype  = "ext4"
  options = "defaults"
  ensure  = "mounted"   # or "unmounted"
}

kernel_module "br_netfilter" { ensure = "present" }   # or "absent"
```

### `line_in_file` / `block_in_file`

Manage a single line or a marked block inside an existing file, in place.

```hcl
line_in_file "forwarding" {
  path   = "/etc/sysctl.conf"
  line   = "net.ipv4.ip_forward = 1"
  ensure = "present"
}

block_in_file "traefik-hosts" {
  path   = "/etc/hosts"
  marker = "traefik"
  block  = "10.0.0.10 traefik.internal\n"
  ensure = "present"
}
```

### `beacon`

Configure an agent-side watcher that emits a [fleet event](events.md) on a state
transition. Beacons are not converged like resources; they configure what the
agent watches. `interval` (seconds, default 10) sets the poll cadence.

```hcl
beacon "traefik-down" {
  type     = "service"
  service  = "traefik"
  interval = 1
}

beacon "config-changed" {
  type = "file"
  path = "/etc/traefik/traefik.yml"
}

beacon "root-disk" {
  type       = "disk"
  mountpoint = "/"
  threshold  = 90
}
```

See [Beacons](events.md#beacons) for the event each type emits.

## Desired state, drift, and dry-run

An applied document becomes the agent's **desired state**: persisted, re-issued on reconnect, and re-converged periodically to repair drift.

- Inspect it: `GET /agents/{id}/state`.
- Preview a converge without writing: `POST /agents/{id}/test` (one agent) or `POST /profiles/{id}/test` (every matching online agent) reports what *would* change.

See the [HTTP API reference](api.md) for the full endpoint list.
