# konfig

konfig manages configuration and runs commands across fleets of machines. You declare the state you want, and konfig makes each machine match it. You can also run a command on many machines at once.

[![CI](https://github.com/kontrolplane/konfig/actions/workflows/ci.yml/badge.svg)](https://github.com/kontrolplane/konfig/actions/workflows/ci.yml) [![Go Report Card](https://goreportcard.com/badge/github.com/kontrolplane/konfig)](https://goreportcard.com/report/github.com/kontrolplane/konfig) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) ![Go](https://img.shields.io/badge/go-1.25-00ADD8?logo=go&logoColor=white)

konfig has three parts. The **controlplane** is the central server, the brain that stores what you want and talks to agents. An **agent** is a small program on each managed machine. It connects out to the controlplane and does the work. **NATS** is the message bus between them.

You pick which machines an operation runs on by the **facts** they report, such as their hostname, OS, or a role you assign. There is no inventory file to keep in sync. Every fleet operation fans out over NATS in parallel, and re-running a config that is already applied is nearly free.

Here is a config that installs Traefik, writes its config file, and keeps the service running:

```hcl
package "traefik" { ensure = "present" }

file "traefik-config" {
  path     = "/etc/traefik/traefik.yml"
  source   = "konfig://traefik.yml"     # content from the org file store
  require  = [package.traefik]
}

service "traefik" {
  ensure = "running"
  watch  = [file.traefik-config]      # restart when the config changes
}
```

Applying this config **converges** each machine: konfig installs what is missing and fixes anything that has drifted from the desired state. Converging is safe to repeat as often as you like.

## Highlights

- **Declarative resources**. konfig converges each resource idempotently: `file`, `package`, `service`, `command`, `user`, `group`, `cron`, `git`, `archive`, `sysctl`, `mount`, `kernel_module`, `line_in_file`, `block_in_file`.
- **Config as code**. An org points at a [git repo](docs/file-store.md); the controlplane reconciles every agent to match it. [profiles, values, and modules](docs/profiles-values-modules.md) — and [reactors, orchestrations, and schedules](docs/orchestration.md) — are declared in a `konfig.hcl` manifest and managed only in git — one source of truth, PR-reviewed.
- **Fact-based targeting**. A [profile](docs/profiles-values-modules.md)'s selector applies config to agents by their facts; values and modules keep data and reusable bundles DRY.
- **Fleet execution**. `konfig run --fact role=edge command '...'` fans out over NATS with streaming results and rolling batches; agentless [SSH hosts](docs/deployment.md#agentless-ssh-hosts) join the same fan-out and converge with no resident agent.
- **Secrets sealed in git**. [`konfig seal`](docs/secrets.md) encrypts a value to your org's key and prints an `ENC[...]` string safe to commit; the controlplane opens it only while rendering an agent's state, never over the API. External `env://` and `file://` references work too.
- **File store**. Ship file content by reference (`source = "konfig://..."`); artifacts sync from the repo's `files/` directory.
- **Events**. A live [event stream](docs/events.md) of fleet activity with optional history replay; beacons and reactors turn a service going down into an automatic re-converge.
- **Requisites**. `require`, `watch`, and `on_changes` order a converge and trigger change-driven actions like service restarts.
- **HCL config**, interpolated with the agent's facts and values (`content = "host ${hostname} in ${value.env}"`).
- **One controlplane, three ways to use it**: a CLI, an HTTP API, and a web UI.

## Quickstart

```sh
make up                        # controlplane, agent, nats, postgres, web client
curl localhost:10720/health    # 200 OK
open http://localhost:5173     # web UI

# apply a config to one agent
curl -X POST "localhost:10720/agents/<agent-id>/apply" --data-binary @config.hcl

# or run a command across the fleet
konfig run --fact role=edge command 'systemctl reload traefik'
```

See [Getting started](docs/getting-started.md) for a full walkthrough.

## Architecture

konfig is two Go binaries: the **controlplane** and the **agent**. NATS connects them, PostgreSQL stores the controlplane's data, and a React web client sits on top. Each agent holds a single outbound NATS connection, so managed machines need no inbound ports.

```mermaid
flowchart LR
  git[("git repo<br/>konfig.hcl · files/")]
  cli["konfig CLI"]
  ui["web console"]
  ext["your automation"]

  subgraph control["control plane"]
    api["HTTP API<br/>auth · event stream · metrics"]
    sync["git sync<br/>poll · webhook"]
    render["targeting & render<br/>profiles · values · modules · secrets"]
    auto["automation<br/>reactors · schedules · orchestrations · drift"]
    db[("PostgreSQL<br/>agents · tasks · state · file store · keys")]
  end

  bus(("NATS<br/>JetStream"))

  subgraph fleet["managed machines"]
    a1["agent<br/>facts · converge · beacons"]
    a2["agent"]
  end

  ssh["ssh host<br/>no agent"]

  git -. sync .-> sync
  cli -->|HTTP| api
  ui -->|"HTTP · SSE"| api
  ext -->|HTTP| api

  sync --> render
  api --> render
  auto --> render
  render --- db

  render <==>|"state runs · results · artifacts"| bus
  bus <==> a1
  bus <==> a2
  render -. ssh .-> ssh
  bus -. "fleet events" .-> auto
```

Two directions matter. **Down**: a manifest in git is the source of truth — the controlplane reconciles it, renders each machine's desired state (resolving values and opening sealed secrets), and dispatches it over NATS; machines that cannot run an agent are converged over SSH instead. **Up**: agents report facts, task results, and beacon events, which feed the live event stream and the reactors that turn "a service went down" into an automatic re-converge.

Every agent holds one outbound NATS connection and listens on no port, so managed machines need no inbound firewall rule.

More in [docs/architecture.md](docs/architecture.md).

## Performance

Speed is a measured number, not a slogan. `make benchmark` spins up an ephemeral NATS + controlplane and drives N simulated agents through the real protocol (`-agents` sets N; CI runs 100 with thresholds so a fan-out latency regression fails the build). On a dev laptop, a fleet-wide `konfig run` across 100 agents streams its first result in ~10 ms and completes in ~110 ms; a fleet-wide converge (100 per-agent desired states rendered and dispatched) completes in ~110 ms. At 1000 agents, ten times the fleet, the first result arrives in ~20 ms and the job completes in ~130 ms: the extra 900 agents add roughly 20 ms. Result streaming polls every 100 ms, which dominates the completion figure. The fan-out itself is single-digit to low-tens of milliseconds.

The agent stays small on purpose: a ~6.5 MB static binary (`CGO_ENABLED=0`, stripped) that idles at ~10 MB resident and holds exactly one outbound NATS connection with no listening port, so it fits on constrained hosts and needs no inbound firewall rule.

Re-running a config that is already applied is near-free: an agent hashes the desired state it receives and, on a redundant reconnect/heartbeat re-dispatch of the exact state it last converged clean, skips the check pass entirely. Measured on the real agent code (`go test ./cmd/agent -bench NoOpConverge`), a no-op converge of 20 already-satisfied files drops from ~800 µs (full check pass) to ~20 µs (a hash compare): ~40× cheaper. The periodic drift check and beacons never take this path, so out-of-band drift is still caught.

## Documentation

| Guide | |
|-------|--|
| [Getting started](docs/getting-started.md) | Run the stack and apply your first config |
| [Architecture](docs/architecture.md) | Components, transports, converge flow |
| [Configuration & resources](docs/configuration.md) | HCL, every resource type, requisites |
| [Profiles, values & modules](docs/profiles-values-modules.md) | Fleet targeting by facts |
| [File store & git source](docs/file-store.md) | Content by reference, config as code |
| [Secrets](docs/secrets.md) | Seal a secret into git, opened only at render time |
| [Events](docs/events.md) | The fleet event stream, beacons, and reactors |
| [Self-healing demo](docs/demonstration.md) | Beacon to reactor to converge, hands-free |
| [CLI reference](docs/cli.md) | The `konfig` command |
| [HTTP API reference](docs/api.md) | Every endpoint |
| [Deployment](docs/deployment.md) | Production setup, environment, auth |

## Project status

konfig is pre-1.0 and under active development. See the [roadmap](ROADMAP.md) for what's built and what's next.

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md). For security issues, follow [SECURITY.md](SECURITY.md) rather than opening a public issue.

## License

[MIT](LICENSE) © kontrolplane
