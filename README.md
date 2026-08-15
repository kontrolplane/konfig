<p align="center">
  <h1 align="center">
    <a href="https://kontrolplane.dev">
      <img width="1500" alt="kontrolplane header" src="./assets/kontrolplane-header.svg">
    </a>
  </h1>
</p>

`konfig` manages configuration and runs commands across fleets of machines. You declare the state you want, and konfig makes each machine match it. You can also run a command on many machines at once.

---

konfig has three parts. The **controlplane** is the central server, the brain that stores what you want and talks to agents. An **agent** is a small program on each managed machine. It connects out to the controlplane and does the work. **NATS** is the message bus between them.

You pick which machines an operation runs on by the **facts** they report, such as their hostname, OS, or a role you assign. There is no inventory file to keep in sync. Every fleet operation fans out over NATS in parallel, and re-running a config that is already applied is nearly free.

Here is a config that installs Traefik, writes its config file, and keeps the service running:

```hcl
package "traefik" { ensure = "present" }

file "traefik_config" {
  path     = "/etc/traefik/traefik.yml"
  source   = "konfig://traefik.yml"     # content from the org file store
  require  = [
    package.traefik
  ]
}

service "traefik" {
  ensure = "running"
  watch  = [
    file.traefik_config                 # restart when the config changes
  ]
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
  ops["cli | console"]
  cp["controlplane"]
  db[("postgresql")]
  bus(("nats"))
  agents["agents"]

  git -. sync .-> cp
  ops --> cp
  cp --- db
  cp <==> bus
  bus <==> agents
```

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
