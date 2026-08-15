# cli reference

`konfig` is the command-line tool that talks to the controlplane. It is a single static binary. Build it with `make build` (→ `bin/konfig`) or `go build ./cmd/konfig`.

## configuration

`konfig` needs two things to reach the controlplane: an endpoint and a token. It looks for each value in three places, and the first one it finds wins:

1. Command-line flag
2. Environment variable
3. `~/.config/konfig/config.json`

| Flag | Env | Config key | Default |
|------|-----|-----------|---------|
| `--endpoint` | `KONFIG_ENDPOINT` | `endpoint` | `http://localhost:8080` |
| `--token` | `KONFIG_TOKEN` | `token` | none |
| `-o json` | none | none | table output |

The endpoint default is the controlplane binary's own default port (`8080`). The Compose stack publishes the controlplane on `SERVER_PORT` (`10720`), so against it set `--endpoint http://localhost:10720` or `KONFIG_ENDPOINT`.

The token is a session JWT, from the web login, or from `konfig login` (see below). It is sent as the `Authorization` cookie. Every command prints tables by default; add `-o json` to get raw JSON instead.

In dev/no-auth mode (controlplane without `DATABASE_URL`) no token is needed at all.

## commands

### `konfig login --user <u> --password <p>`

Authenticate with username/password (HTTP Basic) and save the resulting token and endpoint to `~/.config/konfig/config.json`, so later commands need neither `--token` nor `--endpoint`. Requires a controlplane with `BASIC_AUTH_USER` / `BASIC_AUTH_PASSWORD` set (see [deployment](deployment.md#authentication)). Example:

```sh
konfig login --endpoint http://localhost:8080 --user admin --password admin
```

### `konfig agents`

List every registered agent. Shows status, os/arch, and facts.

### `konfig state <agent>`

Show one agent's desired state.

### `konfig run --fact <k=v> <function> [args]`

Run a function across a targeted slice of the fleet.

Repeat `--fact key=value` to narrow the target; the facts are ANDed together. A glob value matches with `matches`; any other value matches with `equals`. Results stream live from the job's SSE endpoint.

```sh
konfig run --fact role=web command 'systemctl reload traefik'
konfig run --fact role=web --fact env=prod package traefik
```

Functions: `ping`, `command <cmd>`, `package <name> [absent]`, `service <name> [stopped]`, `file <path>` (read), `converge`. Add `-batch 10%` (or a count) for a rolling fan-out.

Matching [ssh inventory](deployment.md#agentless-ssh-hosts) hosts join the same fan-out (shown as `ssh:<name>` in the report) when the controlplane has an SSH identity configured: `ping` and `command` always, and `converge` once an applier binary is configured (the controlplane copies it to the host and runs it there). So one `run` spans agents and agentless hosts alike.

### `konfig apply (-f <file> --agent <id> | --profile <name>)`

Push a config document to the fleet.

`--agent` applies it as a per-machine override. `--profile` resolves the profile by name and converges it now.

```sh
konfig apply -f traefik.hcl --agent web-01
konfig apply --profile "web servers"
```

### `konfig test [--agent <id> | --profile <name>]`

Preview an apply without changing anything. Polls the task and prints the per-resource "would change" report; for a `file` whose body differs, the report includes a unified diff of the change.

```
web-marker: would change
  @@ -1 +1 @@
  -web host old
  +web host new
```

### `konfig jobs [id]`

List fleet jobs. Pass an `id` to show one job with its per-agent results.

### `konfig events`

Tail fleet [events](events.md) as they happen (Ctrl-C to stop): agent lifecycle,
job returns, state-run results, and beacon firings. Add `-o json` to emit one
raw event per line for piping into `jq`.

```sh
konfig events
konfig events -o json | jq 'select(.category == "beacon")'
```

### `konfig reactors`

List [reactors](events.md#reactors): event→action rules. Reactors are declared
as `reactor` blocks in the config repo's `konfig.hcl` and reconciled on sync,
so there is no add/rm.

```sh
konfig reactors
```

### `konfig orchestrations [list | run <name> | runs [id]]`

List and run [orchestrations](orchestration.md): ordered multi-agent workflows.
Orchestrations are declared as `orchestration` blocks in the config repo's
`konfig.hcl`; running one remains a CLI action.

```sh
konfig orchestrations                      # list
konfig orchestrations run rolling_deploy   # run it and follow each step live
konfig orchestrations runs                 # run history
```

`run` follows the run, printing each step as it resolves; it exits non-zero if
the run fails.

### `konfig schedules`

List cron [schedules](orchestration.md#scheduling). Schedules are declared as
`schedule` blocks in the config repo's `konfig.hcl`.

```sh
konfig schedules
```

### `konfig files [list | put <name> [-f <path>] | get <name> | rm <name>]`

Manage the [file store](file-store.md). `put` reads from `-f <path>` or from stdin.

```sh
konfig files put traefik.yml -f ./traefik.yml
konfig files
konfig files get traefik.yml
konfig files rm traefik.yml
```

### `konfig git-source [show | set <repo> [branch] | sync | rm]`

Configure and trigger the org [git source](file-store.md#git-source-config-as-code). `show` includes the `webhook_secret` for the push-triggered sync URL (`POST /git-source/webhook/{secret}`).

```sh
konfig git-source set https://github.com/acme/config.git main
konfig git-source sync
```

### `konfig ssh-hosts`

List the org's SSH inventory: hosts managed over SSH rather than with an agent. Declared as `ssh_host` blocks in the config repo's `konfig.hcl` and reconciled on sync, so this is read-only.

```sh
konfig ssh-hosts   # name, address, user, facts
```

### `konfig seal [--value <secret>]`

Encrypt a secret to the organisation's public key and print an `ENC[...]` string safe to commit inside a `value` block. The controlplane opens it only while rendering an agent's state. Reads the secret from `--value` or, if omitted, from stdin. See [secrets](secrets.md).

```sh
konfig seal --value 'super-secret-password'
printf '%s' "$password" | konfig seal
```

### `konfig validate [-d <dir>]`

Validate a config repo locally - no controlplane needed, so it runs in CI on config-repo pull requests. Parses the manifest and every document (with placeholder variables standing in for facts, values, and params), and checks include references, duplicate names, and that every `konfig://` source has a matching file under `files/`. Exits non-zero listing the problems, or prints a summary:

```sh
konfig validate -d .
valid: 5 profiles, 3 values, 4 modules
```

### `konfig fmt [-d <dir>] [-check] [-diff] [-w]`

Rewrite a config repo's HCL to its canonical form - no controlplane needed, so it runs in CI next to `validate`. The formatting is `hclwrite`'s, the same one `terraform fmt` applies: two-space indent, one space around `=`, and attribute values aligned within a block.

It formats `konfig.hcl` and every `.hcl` file under the repo, found by walking the tree rather than by following the manifest, so a document not yet referenced from `konfig.hcl` is formatted too. Skipped: dot directories (`.git`), symlinks, and `files/` - those are [file-store](file-store.md) artifacts delivered to agents byte for byte, so an `.hcl` artifact there is content, not konfig config.

| Flag | Meaning |
|------|---------|
| `-d <dir>` | config repository directory (default `.`) |
| (none) | rewrite the files in place, naming each one changed |
| `-check` | write nothing; list the files that need formatting and exit non-zero |
| `-diff` | print a unified diff of what would change, and write nothing |
| `-w` | write as well, so `-diff -w` both shows and applies. `-check` never writes |

A file that is already canonical is never rewritten, so nothing churns its mtime. A file that does not parse is reported and left completely alone rather than half-formatted (`hclwrite`'s formatter re-spaces tokens without understanding them, so on broken input it would produce misleading output); `fmt` then exits non-zero.

```sh
konfig fmt                 # rewrite in place
konfig fmt -check          # CI: exit non-zero if anything is unformatted
konfig fmt -diff           # show what would change
```

`-diff` output carries `a/` and `b/` prefixes, so it is a patch `git apply` accepts:

```
--- a/profiles/baseline.hcl
+++ b/profiles/baseline.hcl
@@ -23,7 +23,7 @@
 file "auto_upgrades" {
-  path   = "/etc/apt/apt.conf.d/20auto-upgrades"
+  path = "/etc/apt/apt.conf.d/20auto-upgrades"
```

### `konfig version [-o json]`

Print the binary's version, commit, and build date - what a bug report needs to say which binary it came from, and what makes a CLI/controlplane skew diagnosable.

```sh
konfig version
konfig v0.4.0
commit:   45ee84e
built:    2026-08-13T15:21:37Z
go:       go1.25.0 darwin/arm64
```

`make build` stamps the values in with `-ldflags -X` (override with `VERSION=v1.0.0 make build`). A binary built any other way - `go install`, `go build`, `go run` - falls back to the module's embedded build info, so it still reports the module pseudo-version, the commit, and the commit time; `modified: true` means the tree had uncommitted changes. `-o json` emits the same fields for scripts:

```sh
konfig version -o json | jq -r .commit
```

### `konfig completion bash`

Print a bash completion script:

```sh
source <(konfig completion bash)
```
