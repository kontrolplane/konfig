# Getting started

konfig manages machine configuration declaratively and runs commands across a fleet. This guide brings up the full stack locally and converges a first resource on an agent.

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) with Compose, **or** Go 1.25+ to run the binaries directly.

## Run the stack

```sh
make up
```

`make up` copies `.env.example` to `.env` on first run and starts five services with Docker Compose:

| Service | Role |
|---------|------|
| `controlplane` | Orchestration API + NATS handler (Go) |
| `agent` | Applies config on a managed host (Go) |
| `messagebus` | NATS: controlplane ↔ agent transport |
| `database` | PostgreSQL: persisted state |
| `client` | React web UI |

Once it is up:

```sh
curl localhost:10720/health          # 200 OK
curl localhost:10720/agents          # the agent registers within a few seconds
open http://localhost:5173           # web UI: dashboard, agents, apply
```

## Apply your first config

Everything an agent should converge to is a declarative document. Apply one to a single agent by id:

```sh
cat > motd.hcl <<'EOF'
file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig\n"
  mode    = "0644"
}
EOF

curl -X POST "localhost:10720/agents/<agent-id>/apply" \
  --data-binary @motd.hcl
```

Re-applying is idempotent: the agent reports `changed` the first time and `unchanged` after. Inspect the result:

```sh
curl localhost:10720/agents/<agent-id>/state   # the agent's desired state
curl localhost:10720/agents/<agent-id>/tasks   # task history
```

## Run a command across the fleet

Targeted execution selects agents by their facts and fans out over NATS:

```sh
konfig run --fact role=web command 'uptime'
```

See the [CLI reference](cli.md) for the full command set, and [Configuration & resources](configuration.md) for everything you can declare.

## Onboard an agent onto a host

The Compose stack ships one agent that registers itself. To bring up an agent on a real host, run the installer with your NATS URL and enrolment token: it downloads the agent binary for the host's OS/arch, installs a `konfig-agent` systemd service, and starts it. The agent opens a single outbound NATS connection and needs no inbound ports.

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

The binaries come from [GitHub Releases](https://github.com/kontrolplane/konfig/releases), published by the `release` workflow on each `v*` tag. See [Deployment](deployment.md#agent-environment) for the full agent environment.

## Running without Docker

Build the binaries and run them against your own NATS and (optionally) Postgres:

```sh
make build            # → bin/controlplane, bin/agent, bin/konfig

NATS_URL=nats://localhost:4222 ./bin/controlplane   # in-memory storage, auth off
NATS_URL=nats://localhost:4222 ./bin/agent
```

Without `DATABASE_URL` the controlplane uses in-memory storage and disables authentication: convenient for development. See [Deployment](deployment.md) for the production configuration.
