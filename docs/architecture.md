# architecture

konfig is two Go programs. The **controlplane** is the central server: the brain that decides what each machine should look like. The **agent** is a small program that runs on each managed machine and makes it so. They talk over a **NATS** message bus, and the controlplane keeps its data in **PostgreSQL**. A React web client rounds it out.

A resident agent always connects *out* to the controlplane, so managed machines need no inbound ports. Machines that cannot run an agent are managed [agentlessly over SSH](deployment.md#agentless-ssh-hosts) instead: the controlplane connects out to them.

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

## components

- **controlplane**: the central service, and the only part that thinks. It exposes the HTTP API, stores the desired state, matches profiles to agents, resolves values and opens [sealed secrets](secrets.md) at render time, schedules state runs and fleet jobs, and answers agent requests over NATS. It holds no state of its own beyond the database.

- **agent**: runs on each managed host. It opens one outbound NATS connection, registers itself, reports facts, receives state runs, and converges each resource idempotently. It is a single static binary with a small footprint. The same binary also runs as a one-shot applier (`konfig-agent apply`) that converges a pushed state and exits, which is how the controlplane converges [agentless SSH hosts](deployment.md#agentless-ssh-hosts).

- **message bus (NATS)**: carries every controlplane ↔ agent exchange. Task dispatch and results are publish/subscribe. Content-addressed file fetches are request/reply. An agent needs only this one connection, and no inbound ports. With JetStream enabled, fleet events are also captured in a stream for [replay](events.md#delivery-semantics).

- **database (PostgreSQL)**: stores agents, tasks, jobs, and desired state (including the last-dispatched state per agent, so partial converge survives a restart). In authenticated mode it also stores organisations, users, teams, profiles, values, modules, the file store, git sources, SSH inventory, and per-organisation sealing keypairs. The schema is applied by numbered migrations recorded in a version table, run on startup; `RETENTION_DAYS` prunes old task and job history, and `GET /metrics` exposes Prometheus counters.

- **web client**: a React app that talks to the same HTTP API.

## how a converge flows

Here is the path from "operator asks" to "machine changed":

1. An operator applies a document (`POST /agents/{id}/apply`), or defines a profile that agents match by their facts.
2. The controlplane parses the document into a **desired state**, resolving values and opening any [sealed secrets](secrets.md) as it renders it for the agent (secrets are opened only on this dispatch path, never in an API response, and are scrubbed from task reports).
3. The controlplane decides what a given agent should run. It does this in three situations: when the agent registers, when a heartbeat reports changed facts, and on a periodic drift check. It merges the matching profiles in priority order, adds any per-agent apply, and dispatches the result as one ordered **state run** over NATS. How much it sends depends on why it is converging: a drift check or reactor sends the full state; a reconnect sends the full state but lets the agent skip it if unchanged; a config change (a manual apply, a profile converge) sends only the resources that changed since the last dispatch plus their requisite closure.
4. The agent acks that it picked the run up (the task flips from `pending` to `running`), sorts the resources by their [requisites](configuration.md#requisites), converges each one idempotently, and publishes a report per resource. On a reconnect or heartbeat re-dispatch of a state the agent already converged clean, it skips the check pass (a desired-state hash compare) and reports a no-op; the periodic drift check never takes this path, so out-of-band drift is still caught.
5. The controlplane records the result as a task.

## transports at a glance

Each row is one kind of message, who sends it, and how NATS carries it.

| Exchange | Direction | NATS pattern |
|----------|-----------|--------------|
| register / heartbeat | agent → controlplane | publish |
| state run / task dispatch | controlplane → agent | publish |
| task start ack | agent → controlplane | publish |
| task result | agent → controlplane | publish |
| artifact fetch (`konfig://`) | agent → controlplane | request / reply |
| fleet events | controlplane → subscribers | publish (`events.<org>.<category>.<name>`) |

File content for `source = "konfig://..."` resources rides the same NATS connection (request/reply on the `artifacts.get` subject). So agents never need an HTTP path back to the controlplane. See [file store](file-store.md).

The controlplane publishes lifecycle, job, and state events on the `events.>` subject tree. `GET /events/stream` tails them, and `konfig events` follows that; with JetStream, `?history=N` replays the last N events before the live tail, otherwise the tail is live-only. See [events](events.md).

## targeting model

There are two ways to say which machines a change applies to, plus one way to reach machines with no resident agent:

- **By id**: `POST /agents/{id}/apply` is a per-machine override.
- **By facts**: [profiles](profiles-values-modules.md) carry a selector, matched against each agent's reported facts at converge time.
- **Agentless SSH hosts**: `ssh_host` inventory declared in the manifest carries the same facts, so the same selectors target it; the controlplane converges it over SSH with the one-shot applier. See [agentless ssh hosts](deployment.md#agentless-ssh-hosts).

Agents report a set of facts automatically: `hostname`, `os`, `arch`, `cpus`, `distro`, `distro_version`, `kernel`, and the detected `package_manager` and `init` system (so config can branch on how a host installs packages or manages services). Operators add custom facts (`role`, `env`, …) via `AGENT_FACTS` or `/etc/konfig/facts`. An agent joins an organisation by enrolling with that organisation's agent token.
