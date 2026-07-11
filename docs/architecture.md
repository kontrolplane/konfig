# Architecture

konfig has two Go binaries: the **controlplane** and the **agent**: connected by a **NATS** message bus, with **PostgreSQL** for persistence and a React web client.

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
  bus <-->|NATS| a3["agent"]
```

## Components

- **controlplane**: the central service. It exposes the HTTP API, stores desired state, matches profiles to agents, schedules state runs and fleet jobs, and answers agent requests over NATS. Stateless apart from the database.

- **agent**: runs on each managed host. It holds one outbound NATS connection, registers itself, reports facts, receives state runs, and converges each resource idempotently. A single static binary with a small footprint.

- **message bus (NATS)**: every controlplane ↔ agent exchange. Task dispatch and results are publish/subscribe; content-addressed file fetches are request/reply. Agents need only this one connection: no inbound ports.

- **database (PostgreSQL)**: persists agents, tasks, jobs, desired state, and: in authenticated mode: organisations, users, teams, profiles, values, modules, the file store, and git sources.

- **web client**: a React app over the same HTTP API.

## How a converge flows

1. An operator applies a document (`POST /agents/{id}/apply`) or defines a profile that a set of agents match by their facts.
2. The controlplane parses the document into a **desired state** and persists it.
3. On agent registration, on a heartbeat that changes facts, and on a periodic drift check, the controlplane computes the agent's effective desired state (matching profiles merged in priority order, then the per-agent apply) and dispatches it as one ordered **state run** over NATS.
4. The agent topologically sorts the resources by their [requisites](configuration.md#requisites), converges each one idempotently, and publishes a per-resource report back.
5. The controlplane records the result as a task.

## Transports at a glance

| Exchange | Direction | NATS pattern |
|----------|-----------|--------------|
| register / heartbeat | agent → controlplane | publish |
| state run / task dispatch | controlplane → agent | publish |
| task result | agent → controlplane | publish |
| artifact fetch (`konfig://`) | agent → controlplane | request / reply |
| fleet events | controlplane → subscribers | publish (`events.<org>.<category>.<name>`) |

File content for `source = "konfig://..."` resources rides the same NATS connection (request/reply on the `artifacts.get` subject), so agents never need an HTTP path back to the controlplane. See [File store](file-store.md).

The controlplane publishes lifecycle, job, and state events on the `events.>` subject tree; `GET /events/stream` tails them and `konfig events` follows that. See [Events](events.md).

## Targeting model

- **By id**: `POST /agents/{id}/apply` is a per-machine override.
- **By facts**: [profiles](profiles-values-modules.md) carry a selector matched against each agent's reported facts at converge time.

Agents report `hostname`, `os`, and `arch` automatically; operators add custom facts (`role`, `env`, …) via `AGENT_FACTS` or `/etc/konfig/facts`. An agent joins an organisation by enrolling with that organisation's agent token.
