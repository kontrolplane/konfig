<p align="center">
  <h1 align="center">
    <a href="https://kontrolplane.dev">
      <img width="1500" alt="kontrolplane header" src="./assets/kontrolplane-header.svg">
    </a>
  </h1>
</p>

`konfig` manages configuration and runs commands across fleets of machines. You declare the state you want, and konfig makes each machine match it. You can also run a command on many machines at once.

<p align="center">
  <a href="https://github.com/kontrolplane/konfig/actions/workflows/ci.yml"><img alt="ci" src="https://github.com/kontrolplane/konfig/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://goreportcard.com/report/github.com/kontrolplane/konfig"><img alt="go report card" src="https://goreportcard.com/badge/github.com/kontrolplane/konfig"></a>
  <a href="LICENSE"><img alt="license: mit" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="go 1.25" src="https://img.shields.io/badge/go-1.25-00ADD8?logo=go&logoColor=white">
</p>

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

## highlights

- **Declarative resources**. konfig converges each resource idempotently: `file`, `package`, `service`, `command`, `user`, `group`, `cron`, `git`, `archive`, `sysctl`, `mount`, `kernel_module`, `line_in_file`, `block_in_file`.
- **Config as code**. An org points at a [git repo](docs/file-store.md); the controlplane reconciles every agent to match it. [profiles, values, and modules](docs/profiles-values-modules.md) - and [reactors, orchestrations, and schedules](docs/orchestration.md) - are declared in a `konfig.hcl` manifest and managed only in git, one source of truth, PR-reviewed.
- **Fact-based targeting**. A [profile](docs/profiles-values-modules.md)'s selector applies config to agents by their facts; values and modules keep data and reusable bundles DRY.
- **Fleet execution**. `konfig run --fact role=edge command '...'` fans out over NATS with streaming results and rolling batches; agentless [ssh hosts](docs/deployment.md#agentless-ssh-hosts) join the same fan-out and converge with no resident agent.
- **Secrets sealed in git**. [`konfig seal`](docs/secrets.md) encrypts a value to your org's key and prints an `ENC[...]` string safe to commit; the controlplane opens it only while rendering an agent's state, never over the API. External `env://` and `file://` references work too.
- **File store**. Ship file content by reference (`source = "konfig://..."`); artifacts sync from the repo's `files/` directory.
- **Events**. A live [event stream](docs/events.md) of fleet activity with optional history replay; beacons and reactors turn a service going down into an automatic re-converge.
- **Requisites**. `require`, `watch`, and `on_changes` order a converge and trigger change-driven actions like service restarts.
- **HCL config**, interpolated with the agent's facts and values (`content = "host ${hostname} in ${value.env}"`).
- **One controlplane, three ways to use it**: a CLI, an HTTP API, and a web UI.

## quickstart

```sh
make up                        # controlplane, agent, nats, postgres, web client
curl localhost:10720/health    # 200 OK
open http://localhost:5173     # web UI

# apply a config to one agent
curl -X POST "localhost:10720/agents/<agent-id>/apply" --data-binary @config.hcl

# or run a command across the fleet
konfig run --fact role=edge command 'systemctl reload traefik'
```

See [getting started](docs/getting-started.md) for a full walkthrough.

## architecture

konfig is two Go binaries: the **controlplane** and the **agent**. NATS connects them, PostgreSQL stores the controlplane's data, and a React web client sits on top. Each agent holds a single outbound NATS connection, so managed machines need no inbound ports.

```mermaid
flowchart LR
  git[("config in git")]
  ops["konfig CLI<br/>web console<br/>HTTP API"]
  cp["controlplane"]
  db[("PostgreSQL")]
  bus(("NATS"))
  agents["agents"]
  ssh["agentless<br/>ssh hosts"]

  git -. sync .-> cp
  ops --> cp
  cp --- db
  cp <==> bus
  bus <==> agents
  cp -. ssh .-> ssh
```

**Down**: git is the source of truth. The controlplane reconciles it, renders each machine's desired state (resolving values and opening sealed secrets), and dispatches it over NATS; machines that cannot run an agent are converged over SSH instead. **Up**: agents report facts, results and beacon events, which feed the event stream and the reactors that turn "a service went down" into an automatic re-converge.

Every agent holds one outbound NATS connection and listens on no port, so managed machines need no inbound firewall rule. [docs/architecture.md](docs/architecture.md) breaks the controlplane open into its parts.

## performance

Speed is a measured number, not a slogan. `make benchmark` spins up an ephemeral NATS + controlplane and drives N simulated agents through the real protocol (`-agents` sets N; CI runs 100 with thresholds so a fan-out latency regression fails the build). On a dev laptop, a fleet-wide `konfig run` across 100 agents streams its first result in ~10 ms and completes in ~110 ms; a fleet-wide converge (100 per-agent desired states rendered and dispatched) completes in ~110 ms. At 1000 agents, ten times the fleet, the first result arrives in ~20 ms and the job completes in ~130 ms: the extra 900 agents add roughly 20 ms. Result streaming polls every 100 ms, which dominates the completion figure. The fan-out itself is single-digit to low-tens of milliseconds.

The agent stays small on purpose: a ~6.5 MB static binary (`CGO_ENABLED=0`, stripped) that idles at ~10 MB resident and holds exactly one outbound NATS connection with no listening port, so it fits on constrained hosts and needs no inbound firewall rule.

Re-running a config that is already applied is near-free: an agent hashes the desired state it receives and, on a redundant reconnect/heartbeat re-dispatch of the exact state it last converged clean, skips the check pass entirely. Measured on the real agent code (`go test ./cmd/agent -bench NoOpConverge`), a no-op converge of 20 already-satisfied files drops from ~800 µs (full check pass) to ~20 µs (a hash compare): ~40× cheaper. The periodic drift check and beacons never take this path, so out-of-band drift is still caught.

## documentation

| Guide | |
|-------|--|
| [getting started](docs/getting-started.md) | Run the stack and apply your first config |
| [architecture](docs/architecture.md) | Components, transports, converge flow |
| [configuration & resources](docs/configuration.md) | HCL, every resource type, requisites |
| [profiles, values & modules](docs/profiles-values-modules.md) | Fleet targeting by facts |
| [file store & git source](docs/file-store.md) | Content by reference, config as code |
| [secrets](docs/secrets.md) | Seal a secret into git, opened only at render time |
| [events](docs/events.md) | The fleet event stream, beacons, and reactors |
| [orchestration](docs/orchestration.md) | Ordered multi-agent workflows and cron schedules |
| [self-healing demo](docs/demonstration.md) | Beacon to reactor to converge, hands-free |
| [cli reference](docs/cli.md) | The `konfig` command |
| [http api reference](docs/api.md) | Every endpoint |
| [deployment](docs/deployment.md) | Production setup, environment, auth |

## project status

konfig is pre-1.0 and under active development. See the [roadmap](ROADMAP.md) for what's built and what's next.

## contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md). For security issues, follow [SECURITY.md](SECURITY.md) rather than opening a public issue.

## license

[MIT](LICENSE) © kontrolplane

## contributors

[//]: kontrolplane/generate-contributors-list

<a href="https://github.com/levivannoort"><img src="https://avatars.githubusercontent.com/u/73097785?v=4" title="levivannoort" width="50" height="50"></a>

[//]: kontrolplane/generate-contributors-list

</br>

<p align="center">
  <img width="1500" alt="kontrolplane footer" src="./assets/kontrolplane-footer.svg">
</p>
