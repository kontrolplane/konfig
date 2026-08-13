# getting started

konfig manages machine configuration declaratively and runs commands across a fleet. On this page you'll start the whole stack on your own machine, apply your first config to an agent, run a command across the fleet, and (optionally) onboard an agent onto a real host.

A few terms you'll meet below:

- **controlplane**: the central server that stores desired state and orchestrates work.
- **agent**: a small program running on each managed machine.
- **resource**: one declared piece of desired state (a file, a package, etc.).
- **converge**: make a machine match its declared state; safe to run repeatedly.

## prerequisites

- [Docker](https://docs.docker.com/get-docker/) with Compose, **or** Go 1.25+ to run the binaries directly.
- The [konfig-state](https://github.com/kontrolplane/konfig-state) example, checked out next to this repository, which `make up` mounts as the fleet's config: `git clone https://github.com/kontrolplane/konfig-state ../konfig-state`.

## 1. run the stack

Start everything with one command:

```sh
make up
```

On first run this copies `.env.example` to `.env`, then starts the stack with Docker Compose:

| Service | Role |
|---------|------|
| `controlplane` | Orchestration API + NATS handler (Go) |
| `kontrolplane-application-01` / `kontrolplane-postgresql-01` | The agents, one per [konfig-state](https://github.com/kontrolplane/konfig-state) tier, enrolled into the seeded `example` organisation. Each runs systemd, so `service` and `sysctl` resources converge for real (Go) |
| `seed` | One-shot: seeds the `example` org and its `admin` owner. Behind the `example` compose profile, so `make up-github` skips it (see [signing in with github](#signing-in-with-github-instead)) |
| `messagebus` | NATS with JetStream: controlplane ↔ agent transport, and the event backlog the console replays |
| `database` | PostgreSQL: persisted state |
| `client` | React web UI |

Once it's up, check that each piece is reachable:

```sh
curl localhost:10720/health          # 200 OK
curl localhost:10720/agents          # the agents register within a few seconds
open http://localhost:5173           # web UI: dashboard, agents, events, apply
```

You should see `200 OK` from `/health`, the agents listed by `/agents` after a few seconds (once you're authenticated), and the web UI open in your browser. The controlplane clones the mounted konfig-state and reconciles its profiles onto the matching agents within the two-minute poll.

**Sign in as `admin` / `admin`**, both in the console's username and password form and for the CLI (`konfig login --user admin --password admin`). That account owns the seeded `example` organisation, which is the one the stack's agents enrol into. Everything in konfig is org-scoped, so signing in to a *different* organisation shows an empty fleet and an empty [events](events.md) page: the agents are reporting elsewhere. Signing in with GitHub provisions a personal organisation, which is exactly that case, so use `make up-github` below if GitHub is how you want to sign in.

With the fleet converging, the console's **events** page is the fastest way to see konfig working: agent lifecycle, each converge with its summary, job returns, and beacon firings, live and with recent history replayed.

### signing in with github instead

`make up` seeds an `example` organisation with a username/password owner, and the agents enrol into it. A GitHub sign-in lands in a *different* organisation, so the console would show a fleet that is not yours. `make up-github` removes the collision by leaving the deployment empty:

```sh
# in .env
GITHUB_CLIENT_ID=…            # an OAuth app whose callback is
GITHUB_CLIENT_SECRET=…        # http://localhost:10720/authentication/github/callback
AGENT_ENROLMENT_TOKEN=…       # any value of your own, not EXAMPLE_AGENT_TOKEN
```

```sh
make up-github
```

No `example` organisation is seeded and username/password login is off, so the login page offers GitHub only. The organisation your first sign-in creates claims `AGENT_ENROLMENT_TOKEN`, and the agents, carrying that same value, enrol into it on their next heartbeat (~10s) and announce themselves on your event stream. One organisation, yours, owning the fleet.

The switch needs a database with no organisation in it yet, because a token belongs to exactly one organisation and is never taken from the one holding it. On a stack you have already run:

```sh
docker compose --profile example down -v   # drops the postgres volume, wiping orgs and history
make up-github
```

To keep an existing database instead, copy your organisation's agent token from the console (**organisation → agent token**) into `AGENT_ENROLMENT_TOKEN` in `.env` and restart the agents: the token already points at your organisation, so the fleet re-homes on the next heartbeat.

## 2. apply your first config

Everything an agent converges to is a declarative document. Here you'll write one resource and apply it to a single agent by id.

First, create the document. This declares one `file` resource:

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

## 3. manage the fleet from git (the real workflow)

Applying to one agent by id is the taste. The way you actually run konfig is **config as code**: an org points at a git repo, and the controlplane reconciles every agent to match it. Config is reviewed in a PR, not pushed by hand - and profiles, values, modules, reactors, orchestrations, and schedules are managed *only* this way, so there is one source of truth.

A repo has a `konfig.hcl` manifest plus a `files/` directory. There's a copyable example at [kontrolplane/konfig-state](https://github.com/kontrolplane/konfig-state):

```
konfig.hcl                    # profile / value / module blocks - what runs where
profiles/baseline.hcl         # a profile's resources (document = "profiles/baseline.hcl")
modules/ssh-hardening.hcl     # a reusable module
files/traefik/traefik.yml     # file-store content (source = "konfig://traefik/traefik.yml")
```

Point your org at it and sync:

```sh
konfig git-source set https://github.com/<you>/config.git main
konfig git-source sync        # or wait for the 2-minute poll loop
konfig git-source             # last sha, last sync, any parse error
```

A `profile` applies its document to every agent its **selector** matches (by fact, e.g. `role = web`). Edit the repo, merge, sync - the change rolls out; remove a block and the next sync deletes it. See [profiles, values & modules](profiles-values-modules.md) for the manifest syntax and [file store & git source](file-store.md) for how content and reconciliation work.

## 4. run a command across the fleet

Instead of targeting one agent by id, you can select agents by their facts (`key=value` labels) and fan the command out over NATS:

```sh
konfig run --fact role=edge command 'uptime'
```

This runs `uptime` on every agent whose facts include `role=edge` and returns their output.

See the [cli reference](cli.md) for the full command set, and [configuration & resources](configuration.md) for everything you can declare.

## 5. onboard an agent onto a host (optional)

The Compose stack ships one agent that registers itself, so you don't need this to finish the walkthrough. To bring up an agent on a real host, run the installer with your NATS URL and enrolment token. It downloads the agent binary for the host's OS/arch, installs a `konfig-agent` systemd service, and starts it. The agent opens a single outbound NATS connection and needs no inbound ports.

1. **Get the enrolment token.** In the web UI open your organisation → **agent token** (or `GET /organisation/agent-token`). This joins the agent to that organisation, making it eligible for the org's profiles, values, and file store. The controlplane's global `AGENT_TOKEN` also works but leaves the agent unassigned.

2. **Run the installer.**

   ```sh
   curl -fsSL https://raw.githubusercontent.com/kontrolplane/konfig/main/install.sh | \
     KONFIG_NATS_URL=nats://<token>@<controlplane-host>:4222 \
     KONFIG_AGENT_TOKEN=<org-agent-token> \
     KONFIG_AGENT_FACTS='role=edge,environment=production' sh
   ```

   `KONFIG_AGENT_ID` and `KONFIG_AGENT_NAME` default to the hostname; `KONFIG_AGENT_FACTS` are the `key=value` facts used to target the agent. Omit the token/URL to only install the binary. Without systemd the installer prints the manual run command instead.

3. **Verify it registered.**

   ```sh
   curl localhost:10720/agents          # the new agent appears within a few seconds
   ```

   You should see the new agent in the list.

The binaries come from [GitHub Releases](https://github.com/kontrolplane/konfig/releases), published by the `release` workflow on each `v*` tag. See [deployment](deployment.md#agent-environment) for the full agent environment.

## running without docker

Prefer to skip Docker? Build the binaries and run them against your own NATS and (optionally) Postgres:

```sh
make build            # → bin/controlplane, bin/agent, bin/konfig

PORT=10720 NATS_URL=nats://localhost:4222 ./bin/controlplane   # in-memory storage, auth off
NATS_URL=nats://localhost:4222 ./bin/agent
```

The standalone binary listens on `8080` unless `PORT` is set; the example sets `PORT=10720` so the `curl` commands earlier on this page work unchanged. Without `DATABASE_URL` the controlplane uses in-memory storage and disables authentication: convenient for development. See [deployment](deployment.md) for the production configuration.
