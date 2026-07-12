# Getting started

konfig manages machine configuration declaratively and runs commands across a fleet. On this page you'll start the whole stack on your own machine, apply your first config to an agent, run a command across the fleet, and (optionally) onboard an agent onto a real host.

A few terms you'll meet below:

- **controlplane** — the central server that stores desired state and orchestrates work.
- **agent** — a small program running on each managed machine.
- **resource** — one declared piece of desired state (a file, a package, etc.).
- **converge** — make a machine match its declared state; safe to run repeatedly.

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) with Compose, **or** Go 1.25+ to run the binaries directly.

## 1. Run the stack

Start everything with one command:

```sh
make up
```

On first run this copies `.env.example` to `.env`, then starts five services with Docker Compose:

| Service | Role |
|---------|------|
| `controlplane` | Orchestration API + NATS handler (Go) |
| `debian-*` / `alpine-*` / `fedora-*` | Six agents — two per distro (a `web` and a `db`) — so you can target across distros or within one (Go) |
| `messagebus` | NATS: controlplane ↔ agent transport |
| `database` | PostgreSQL: persisted state |
| `client` | React web UI |

Once it's up, check that each piece is reachable:

```sh
curl localhost:10720/health          # 200 OK
curl localhost:10720/agents          # the six agents register within a few seconds
open http://localhost:5173           # web UI: dashboard, agents, apply
```

You should see `200 OK` from `/health`, the six agents listed by `/agents` after a few seconds (once you're authenticated), and the web UI open in your browser.

## 2. Apply your first config

Everything an agent converges to is a declarative document. Here you'll write one resource and apply it to a single agent by id.

First, create the document — this declares one `file` resource:

```sh
cat > motd.hcl <<'EOF'
file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig\n"
  mode    = "0644"
}
EOF
```

Then send it to an agent (replace `<agent-id>` with the id from step 1):

```sh
curl -X POST "localhost:10720/agents/<agent-id>/apply" \
  --data-binary @motd.hcl
```

Applying is idempotent: the agent reports `changed` the first time and `unchanged` on every apply after that. Inspect what happened:

```sh
curl localhost:10720/agents/<agent-id>/state   # the agent's desired state
curl localhost:10720/agents/<agent-id>/tasks   # task history
```

You should see your `motd` resource in the state, and an entry in the task history for the apply.

## 3. Run a command across the fleet

Instead of targeting one agent by id, you can select agents by their facts (`key=value` labels) and fan the command out over NATS:

```sh
konfig run --fact role=web command 'uptime'
```

This runs `uptime` on every agent whose facts include `role=web` and returns their output.

See the [CLI reference](cli.md) for the full command set, and [Configuration & resources](configuration.md) for everything you can declare.

## 4. Onboard an agent onto a host (optional)

The Compose stack ships one agent that registers itself, so you don't need this to finish the walkthrough. To bring up an agent on a real host, run the installer with your NATS URL and enrolment token. It downloads the agent binary for the host's OS/arch, installs a `konfig-agent` systemd service, and starts it. The agent opens a single outbound NATS connection and needs no inbound ports.

1. **Get the enrolment token.** In the web UI open your organisation → **agent token** (or `GET /organisation/agent-token`). This joins the agent to that organisation, making it eligible for the org's profiles, values, and file store. The controlplane's global `AGENT_TOKEN` also works but leaves the agent unassigned.

2. **Run the installer.**

   ```sh
   curl -fsSL https://raw.githubusercontent.com/kontrolplane/konfig/main/install.sh | \
     KONFIG_NATS_URL=nats://<token>@<controlplane-host>:4222 \
     KONFIG_AGENT_TOKEN=<org-agent-token> \
     KONFIG_AGENT_FACTS='role=web,env=prod' sh
   ```

   `KONFIG_AGENT_ID` and `KONFIG_AGENT_NAME` default to the hostname; `KONFIG_AGENT_FACTS` are the `key=value` facts used to target the agent. Omit the token/URL to only install the binary. Without systemd the installer prints the manual run command instead.

3. **Verify it registered.**

   ```sh
   curl localhost:10720/agents          # the new agent appears within a few seconds
   ```

   You should see the new agent in the list.

The binaries come from [GitHub Releases](https://github.com/kontrolplane/konfig/releases), published by the `release` workflow on each `v*` tag. See [Deployment](deployment.md#agent-environment) for the full agent environment.

## Running without Docker

Prefer to skip Docker? Build the binaries and run them against your own NATS and (optionally) Postgres:

```sh
make build            # → bin/controlplane, bin/agent, bin/konfig

NATS_URL=nats://localhost:4222 ./bin/controlplane   # in-memory storage, auth off
NATS_URL=nats://localhost:4222 ./bin/agent
```

Without `DATABASE_URL` the controlplane uses in-memory storage and disables authentication: convenient for development. See [Deployment](deployment.md) for the production configuration.
