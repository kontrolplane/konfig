# deployment & configuration

To run konfig for real you need four pieces: the controlplane (the API and web client), PostgreSQL (persistent state), NATS (the message bus between controlplane and agents), and one or more agents (which apply changes on target hosts).

`make up` starts a dev version of this. The difference is what you configure:

- **Dev mode (`make up`)**: no `DATABASE_URL`. State lives in memory and the API is open, no login required. Use it for development only.
- **Production mode**: set `DATABASE_URL` and state persists in PostgreSQL. Setting the database is also what turns authentication on: every API route is now guarded. Add the GitHub OAuth env vars on top and login is enabled. Profiles, values, modules, the file store, and git sources exist only in this mode.

So: PostgreSQL enables auth; GitHub OAuth env enables login. The bundled `compose.yaml` wires up the full production mode end to end.

## controlplane environment

Set on the controlplane process.

| Variable | Purpose |
|----------|---------|
| `PORT` | HTTP listen port |
| `NATS_URL` | Message bus, e.g. `nats://token@host:4222` |
| `DATABASE_URL` | PostgreSQL DSN; unset means in-memory storage and auth off |
| `AGENT_TOKEN` | Global enrolment token; empty disables the shared-secret check |
| `AGENT_ENROLMENT_TOKEN` | Optional: bind this org enrolment token to this deployment's organisation, so agents configured with the same value enrol with no console step |
| `JWT_SIGNING_TOKEN` | HMAC key for session JWTs |
| `JWT_TOKEN_EXPIRY` | Session lifetime |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | OAuth app credentials (enables login) |
| `GITHUB_CALLBACK_URL` | OAuth redirect, `<controlplane>/authentication/github/callback` |
| `FRONTEND_URL` | Web client origin (post-login redirect + CORS) |
| `BASIC_AUTH_USER` / `BASIC_AUTH_PASSWORD` | Both set enables username/password login via `POST /authentication/login` (for the CLI/API without OAuth) |
| `CONVERGE_ON_SYNC` | `false` disables converging agents right after a git sync that changed config; the drift check then applies changes |
| `RETENTION_DAYS` | If > 0, prune task, job, and orchestration-run history older than this many days (hourly sweep). Unset or 0 keeps everything |
| `DRIFT_INTERVAL` | Seconds between drift checks that re-apply desired state to every online agent (default 300). `0` disables the drift check, leaving converges to git sync, reactors, and schedules |
| `SECRETS_ENV_ALLOW` | Environment variables a `value` may read with `env://NAME`, comma separated (a trailing `*` is a prefix). Empty means none: the config repo is untrusted input, so an unrestricted `env://` lets a pull request read the controlplane's own environment. konfig's own secrets (master key, signing token, app private key, tokens, DSN) are refused even when listed |
| `SECRETS_FILE_ROOT` | The one directory a `value` may read inside with `file://PATH`. Empty means none. Symlinks are resolved before the containment check, so a link planted in the root cannot point out of it |
| `KONFIG_SSH_KEY` / `KONFIG_SSH_KNOWN_HOSTS` | Paths to the controlplane's SSH private key and a `known_hosts` file. Both enable agentless execution on `ssh_host` inventory; unset means SSH hosts are never dispatched to |
| `KONFIG_MASTER_KEY` | Base64 32-byte key that enables [sealed secrets](secrets.md), encrypting each org's sealing private key at rest. Unset disables secrets (`ENC[...]` values are never opened) |
| `KONFIG_APPLIER_BINARY` | Path to an agent binary the controlplane copies to `ssh_host` inventory to converge it agentlessly (`/usr/local/lib/konfig/konfig-agent` in the image). Unset means SSH hosts sit out a converge; ping and command still run |

The controlplane runs its migrations on startup (`pkg/storage/migrations/*.sql`, applied in order and recorded in `schema_migrations`), so a fresh PostgreSQL database needs no separate migration step and an existing one upgrades in place.

## agent environment

Set on each agent process.

| Variable | Purpose |
|----------|---------|
| `NATS_URL` | Message bus (same as the controlplane) |
| `AGENT_ID` | Stable identity; defaults to the hostname |
| `AGENT_NAME` | Display name; defaults to the hostname |
| `AGENT_TOKEN` | Enrolment token: an **org** token joins that org; the global token leaves the agent unassigned |
| `AGENT_FACTS` | Custom facts, `key=value` comma/newline separated (also `/etc/konfig/facts`) |
| `KONFIG_CACHE_DIR` | Where `konfig://` artifacts are cached (default: the OS user cache dir, e.g. `~/.cache/konfig/artifacts` on Linux) |
| `KONFIG_COMMAND_TIMEOUT` | Seconds any one command the agent runs may take before it is killed and the resource reported as timed out (default 900). Converges run inline, so an unbounded command stops the agent taking further work while it keeps heartbeating; raise this for a fleet whose installs are legitimately slower |

The agent holds a single outbound NATS connection. It needs no inbound ports and no HTTP path back to the controlplane.

## authentication

Authentication is only active in production mode (`DATABASE_URL` set). In dev mode the API is open and none of the steps below apply.

Human login works like this:

1. Register a GitHub OAuth app; set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, and `GITHUB_CALLBACK_URL`.
2. On first login, konfig provisions a personal organisation and a default team (the user is owner).
3. Sessions are HMAC-signed JWTs (`JWT_SIGNING_TOKEN`) carried in the `Authorization` cookie.
4. Roles: owner / admin / member: gate management endpoints; the last owner cannot be removed.

Alternatively, set `BASIC_AUTH_USER` and `BASIC_AUTH_PASSWORD` to enable username/password login (`POST /authentication/login`, HTTP Basic). A first login provisions an org just like OAuth. Both the CLI (`konfig login --user … --password …`) and the web console use it: the login page shows a username and password form whenever the controlplane offers this method, so a local stack, a CI run, or an air-gapped deployment needs no GitHub app to reach the console.

The client asks which methods a deployment has with `GET /authentication/methods` (public) and renders only those, so a stack with no OAuth app never shows a GitHub button that cannot work.

Agents don't log in. They authenticate to the controlplane with an `AGENT_TOKEN`.

## enrolling agents into an organisation

Each organisation has its own **agent token**, issued when the organisation is created (org page → agent token, or `GET /organisation/agent-token`). Set `AGENT_TOKEN` to that value on the agent and it registers into that organisation, becoming eligible for its profiles, values, and file store. The global `AGENT_TOKEN` (on the controlplane) admits agents but leaves them unassigned.

An agent re-resolves its organisation on every heartbeat, so moving one between organisations is a token change, not a re-install: the next beat (~10s) re-homes it and reconverges it against the new organisation's profiles.

Because everything is org-scoped, the account you sign in as decides what the console shows. Sign in to an organisation the fleet did not enrol into and the agents list and the [event stream](events.md) are both empty and stay that way: the fleet is reporting elsewhere. The `make up` stack enrols its agents into the seeded `example` organisation, so sign in as its owner (`admin` / `admin`) to watch them, or set `AGENT_ENROLMENT_TOKEN` (below) to bind the fleet to your own organisation instead.

### provisioning the token from the environment

Copying a token out of the console by hand does not suit a stack that is brought up from a compose file or a manifest. Set `AGENT_ENROLMENT_TOKEN` on the controlplane **and** as the agents' `AGENT_TOKEN`, both from the same variable, and the deployment wires itself: the controlplane binds that token to this deployment's organisation - the one created on first login, or an existing one that has no token yet - and the agents enrol into it on their next heartbeat.

A token identifies exactly one organisation (enforced by a unique index), so it is claimed once and then left alone: later organisations are issued their own random tokens, and regenerating a token in the console is never overwritten. The claim goes to the first organisation that asks for one, which is why a deployment meant for one sign-in should start with an empty database: `make up-github` skips the seeded `example` organisation for exactly that reason (see [signing in with github](getting-started.md#signing-in-with-github-instead)).

When a token is rebound and an agent's organisation changes under it, the agent re-homes on its next heartbeat and announces itself with an `agent.registered` [event](events.md) in the organisation it joined, so a newly-created organisation sees its fleet arrive rather than an empty stream.

## agentless ssh hosts

Machines that cannot run an agent are declared as [`ssh_host`](file-store.md#git-source-config-as-code) blocks in the config repo, with facts like any other target. To let the controlplane reach them, set `KONFIG_SSH_KEY` (a private key it authenticates with) and `KONFIG_SSH_KNOWN_HOSTS` (host keys it verifies against). Both are required: an unconfigured controlplane never connects, so it fails closed rather than trusting an unknown host.

With that set, a `konfig run` whose function is `ping` or `command` fans out to matching SSH hosts alongside agents, and their results appear in the same job report (as `ssh:<name>`): one config tree, two transports.

`converge` also runs over SSH once you point `KONFIG_APPLIER_BINARY` at an agent binary (baked into the controlplane image at `/usr/local/lib/konfig/konfig-agent`). To converge an SSH host the controlplane copies that binary to `/opt/konfig` on the host (once per build, cached by content hash), gathers the host's facts to refine targeting, renders the host's desired state (the same profiles and values that target agents), and runs the binary there as a one-shot applier. So `package`, `service`, `file`, and a full `converge` apply agentlessly, reusing the exact resource logic an agent runs. The applier converges system state, so the SSH user must be root or equivalent; the host must match the applier's OS and architecture. Without `KONFIG_APPLIER_BINARY`, SSH hosts sit out a converge (ping and command still run).

## upgrading the agent

The agent upgrades itself through the same mechanism it applies everything else: a converge. Declare the desired binary in the config repo and the fleet rolls to it on the next sync, so there is no separate push tool.

Upload the new binary to the file store, then declare it in a profile targeted at the fleet (or a tier). A `file` resource installs the binary; a `command` restarts the service only when the binary changed:

```sh
konfig files put konfig-agent-linux-amd64 -f ./konfig-agent   # the new build
```

```hcl
# profiles/agent-upgrade.hcl, included by a profile that selects your hosts.
file "konfig_agent" {
  path   = "/usr/local/bin/konfig-agent"
  mode   = "0755"
  source = "konfig://konfig-agent-linux-${arch}"
}

# Restart out of band so the converge that triggers it can finish and report
# before systemd stops the running agent. systemd-run schedules a one-shot timer
# a few seconds out; a plain restart would kill the agent mid-report.
command "restart_konfig_agent" {
  run       = "systemd-run --on-active=5 systemctl restart konfig-agent"
  on_changes = [file.konfig_agent]
}
```

Two things make this safe:

- **Pin the version.** `source` resolves by content hash, so an unchanged binary is a no-op converge that transfers nothing and never restarts. Publish a new binary to the file store and the next converge rolls it; nothing rolls until you do.
- **Roll in waves.** Reference the upgrade profile from a tier and converge tiers in order with an [orchestration](orchestration.md) (`batch = "25%"`, like the example repo's `rolling_deploy`), so a bad build reaches a fraction of the fleet before you stop. Because the restart is deferred, each agent reports its converge before it bounces, so the job shows success rather than a dropped connection.

Match the `konfig://` artifact name to each host's `arch` fact (`${arch}` renders it) when the fleet mixes architectures, and upload one binary per architecture.

## observability

The controlplane exposes Prometheus metrics at `GET /metrics` (public, like `/health`): `konfig_up` and `konfig_agents{status="online|offline|unreachable"}`. Point a scrape at it, or use the `node-exporter` and `observability` pieces of the [example config repo](https://github.com/kontrolplane/konfig-state) to monitor the fleet itself.

## high availability

konfig runs as a single controlplane today; scaling it horizontally is deliberately deferred until demand. PostgreSQL is the only stateful component (agents re-register and re-receive their desired state on reconnect), so the durable piece to make HA is your database, run it however you already run Postgres for HA. The live event tail is best-effort over NATS, with a bounded [replay backlog](events.md#delivery-semantics) when the server has JetStream; durable desired-state delivery to offline agents is the remaining planned upgrade (agents already catch up through reconnect re-dispatch).

## security notes

- Put TLS in front of the controlplane's HTTP API and secure the NATS connection (token + TLS): both carry credentials.
- The agent executes converge actions with the privileges it runs as; treat the enrolment token as an access boundary, not a sandbox.
- See [SECURITY.md](../SECURITY.md) for reporting vulnerabilities.

## continuous integration

The repository's GitHub Actions workflow builds, vets, tests, and `gofmt`-checks the Go code (against a Postgres service, so the database-gated tests, including the n-1 to n migration upgrade, run); type-checks, lints, and builds the client; and runs a Compose smoke test (health, the auth boundary, the client serving, the `/metrics` endpoint, and that a sealing key is issued). Match it locally:

```sh
go build ./... && go vet ./... && go test ./... && test -z "$(gofmt -l pkg cmd)"
npm --prefix client run typecheck && npm --prefix client run lint && npm --prefix client run build
```
