# CLI reference

`konfig` is the command-line tool that talks to the controlplane. It is a single static binary. Build it with `make build` (→ `bin/konfig`) or `go build ./cmd/konfig`.

## Configuration

`konfig` needs two things to reach the controlplane: an endpoint and a token. It looks for each value in three places, and the first one it finds wins:

1. Command-line flag
2. Environment variable
3. `~/.config/konfig/config.json`

| Flag | Env | Config key | Default |
|------|-----|-----------|---------|
| `--endpoint` | `KONFIG_ENDPOINT` | `endpoint` | `http://localhost:8080` |
| `--token` | `KONFIG_TOKEN` | `token` | none |
| `-o json` | none | none | table output |

The token is a session JWT, from the web login, or from `konfig login` (see below). It is sent as the `Authorization` cookie. Every command prints tables by default; add `-o json` to get raw JSON instead.

In dev/no-auth mode (controlplane without `DATABASE_URL`) no token is needed at all.

## Commands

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

### `konfig apply -f <file> [--agent <id> | --profile <name>]`

Push a config document to the fleet.

`--agent` applies it as a per-machine override. `--profile` resolves the profile by name and converges it now.

```sh
konfig apply -f traefik.hcl --agent web-01
konfig apply --profile "web servers"
```

### `konfig test [--agent <id> | --profile <name>]`

Preview an apply without changing anything. Polls the task and prints the per-resource "would change" report.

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

### `konfig reactors [list | add <name> ... | rm <name>]`

Manage [reactors](events.md#reactors): event→action rules.

```sh
konfig reactors
konfig reactors add traefik-heal --on beacon.service_down --action converge
konfig reactors add notify --on job.returned --action webhook --webhook https://example.com/hook
konfig reactors rm traefik-heal
```

`--on <category.event>` matches an event; either side may be `*` (or omitted)
for a wildcard. `--action run` also needs `--function`; `--action webhook` needs
`--webhook`.

### `konfig orchestrations [list | add -f <file> | run <name> | runs [id] | rm <name>]`

Manage [orchestrations](orchestration.md): ordered multi-agent workflows.

```sh
konfig orchestrations add -f deploy.json   # create from a JSON document
konfig orchestrations run deploy           # run it and follow each step live
konfig orchestrations runs                 # run history
konfig orchestrations rm deploy
```

`run` follows the run, printing each step as it resolves; it exits non-zero if
the run fails.

### `konfig schedules [list | add -f <file> | rm <name>]`

Manage cron [schedules](orchestration.md#scheduling) that fire a run or an
orchestration.

```sh
konfig schedules add -f nightly.json
konfig schedules
konfig schedules rm nightly-converge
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

Configure and trigger the org [git source](file-store.md#git-source-config-as-code).

```sh
konfig git-source set https://github.com/acme/config.git main
konfig git-source sync
```

### `konfig completion bash`

Print a bash completion script:

```sh
source <(konfig completion bash)
```
