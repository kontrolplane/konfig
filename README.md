# konfig

**Configuration management and remote execution for fleets of machines** : a Go controlplane, a small agent, and NATS between them.

[![CI](https://github.com/kontrolplane/konfig/actions/workflows/ci.yml/badge.svg)](https://github.com/kontrolplane/konfig/actions/workflows/ci.yml) [![Go Report Card](https://goreportcard.com/badge/github.com/kontrolplane/konfig)](https://goreportcard.com/report/github.com/kontrolplane/konfig) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![Go](https://img.shields.io/badge/go-1.25-00ADD8?logo=go&logoColor=white)

konfig converges declarative resources on your hosts and runs commands across a whole fleet in parallel: targeting machines by the facts they report, not by a hand-kept inventory. It aims to be small to operate and fast by construction: every fleet operation fans out over NATS, and no-op converges are near-free.

```hcl
package "traefik" { ensure = "present" }

file "traefik-config" {
  path     = "/etc/traefik/traefik.yml"
  source   = "konfig://traefik.yml"     # content from the org file store
  require  = ["package.traefik"]
}

service "traefik" {
  ensure = "running"
  watch  = ["file.traefik-config"]      # restart when the config changes
}
```

## Highlights

- **Declarative resources**: `file`, `package`, `service`, `cmd`, `user`, `group`, `cron`, `git`, `archive`, `sysctl`, `mount`, `kernel_module`, `line_in_file`, `block_in_file`: each converged idempotently.
- **Fact-based targeting**: [profiles](docs/profiles-values-modules.md) apply config to agents by selector; [values](docs/profiles-values-modules.md) and [modules](docs/profiles-values-modules.md) keep data and reusable bundles DRY.
- **Fleet execution**: `konfig run --fact role=web command '...'` fans out over NATS with streaming results and rolling batches.
- **File store & git source**: ship file content by reference (`source = "konfig://..."`) and sync it from a [git repo](docs/file-store.md).
- **Requisites**: `require` / `watch` / `onchanges` order a converge and trigger change-driven actions like service restarts.
- **HCL**, natively interpolated with the agent's facts and values (`content = "host ${hostname} in ${value.env}"`).
- **A CLI, an HTTP API, and a web UI** over the same controlplane.

## Quickstart

```sh
make up                        # controlplane, agent, nats, postgres, web client
curl localhost:10720/health    # 200 OK
open http://localhost:5173     # web UI

# apply a config to one agent
curl -X POST "localhost:10720/agents/<agent-id>/apply" --data-binary @config.hcl

# or run a command across the fleet
konfig run --fact role=web command 'systemctl reload traefik'
```

See [Getting started](docs/getting-started.md) for a full walkthrough.

## Architecture

Two Go binaries: the **controlplane** and the **agent**: connected by **NATS**, with **PostgreSQL** for persistence and a React web client. Agents hold a single outbound NATS connection and need no inbound ports.

```mermaid
flowchart LR
  subgraph control["control plane"]
    cp["controlplane"]
    db[("PostgreSQL")]
    cp --- db
  end

  op["operator<br/>(konfig CLI / curl)"] -->|HTTP API| cp
  ui["web client"] -->|HTTP API| cp
  git[("git repo")] -.->|poll sync| cp

  cp <-->|NATS| bus(("message bus"))
  bus <-->|NATS| a1["agent"]
  bus <-->|NATS| a2["agent"]
```

More in [docs/architecture.md](docs/architecture.md).

## Documentation

| Guide | |
|-------|--|
| [Getting started](docs/getting-started.md) | Run the stack and apply your first config |
| [Architecture](docs/architecture.md) | Components, transports, converge flow |
| [Configuration & resources](docs/configuration.md) | HCL, every resource type, requisites |
| [Profiles, values & modules](docs/profiles-values-modules.md) | Fleet targeting by facts |
| [File store & git source](docs/file-store.md) | Content by reference, config as code |
| [CLI reference](docs/cli.md) | The `konfig` command |
| [HTTP API reference](docs/api.md) | Every endpoint |
| [Deployment](docs/deployment.md) | Production setup, environment, auth |

## Project status

konfig is pre-1.0 and under active development. See the [roadmap](ROADMAP.md) for what's built and what's next.

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md). For security issues, follow [SECURITY.md](SECURITY.md) rather than opening a public issue.

## License

[MIT](LICENSE) © kontrolplane
