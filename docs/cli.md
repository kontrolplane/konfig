# CLI reference

`konfig` is a single static binary that wraps the controlplane API for day-to-day use. Build it with `make build` (→ `bin/konfig`) or `go build ./cmd/konfig`.

## Configuration

Connection settings come from, in order of precedence: command-line flags, then environment variables, then `~/.config/konfig/config.json`.

| Flag | Env | Config key | Default |
|------|-----|-----------|---------|
| `--endpoint` | `KONFIG_ENDPOINT` | `endpoint` | `http://localhost:8080` |
| `--token` | `KONFIG_TOKEN` | `token` | — |
| `-o json` | — | — | table output |

The token is the JWT issued by the web login, sent as the `Authorization` cookie. `-o json` switches any command to raw JSON.

## Commands

### `konfig agents`

List registered agents with status, os/arch, and facts.

### `konfig state <agent>`

Show an agent's desired state.

### `konfig run --fact <k=v> <function> [args]`

Targeted fleet execution. `--fact key=value` is repeatable and ANDs; a glob value uses `matches`, otherwise `equals`. Results stream live from the job's SSE endpoint.

```sh
konfig run --fact role=web command 'systemctl reload traefik'
konfig run --fact role=web --fact env=prod package traefik
```

Functions: `ping`, `command <cmd>`, `package <name> [absent]`, `service <name> [stopped]`, `file <path>` (read), `converge`. Add `-batch 10%` (or a count) for a rolling fan-out.

### `konfig apply -f <file> [--agent <id> | --profile <name>]`

Push a config document. `--agent` applies it as a per-machine override; `--profile` resolves the profile by name and converges it now.

```sh
konfig apply -f traefik.hcl --agent web-01
konfig apply --profile "web servers"
```

### `konfig test [--agent <id> | --profile <name>]`

Dry-run: polls the task and prints the per-resource "would change" report.

### `konfig jobs [id]`

List fleet jobs, or show one with its per-agent results.

### `konfig events`

Tail fleet [events](events.md) as they happen (Ctrl-C to stop): agent lifecycle,
job returns, state-run results, and beacon firings. Add `-o json` to emit one
raw event per line for piping into `jq`.

```sh
konfig events
konfig events -o json | jq 'select(.category == "beacon")'
```

### `konfig reactors [list | add <name> ... | rm <name>]`

Manage [reactors](events.md#reactors) — event→action rules.

```sh
konfig reactors
konfig reactors add traefik-heal --on beacon.service_down --action converge
konfig reactors add notify --on job.returned --action webhook --webhook https://example.com/hook
konfig reactors rm traefik-heal
```

`--on <category.event>` matches an event; either side may be `*` (or omitted)
for a wildcard. `--action run` also needs `--function`; `--action webhook` needs
`--webhook`.

### `konfig files [list | put <name> [-f <path>] | get <name> | rm <name>]`

Manage the [file store](file-store.md). `put` reads `-f <path>` or stdin.

```sh
konfig files put traefik.yml -f ./traefik.yml
konfig files
konfig files get traefik.yml
konfig files rm traefik.yml
```

### `konfig git-source [show | set <repo> [branch] | sync | rm]`

Configure and trigger the org [git source](file-store.md#git-source--config-as-code).

```sh
konfig git-source set https://github.com/acme/config.git main
konfig git-source sync
```

### `konfig completion bash`

Print a bash completion script:

```sh
source <(konfig completion bash)
```
