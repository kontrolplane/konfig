<p align="center">
  <a href="https://kontrolplane.dev">
    <img width="1500" alt="kontrolplane konfig" src="./assets/kontrolplane-header.svg">
  </a>
</p>

`konfig` manages configuration across a fleet of machines and runs commands on them. you declare the state you want, and konfig makes each machine match it.

---

konfig has three parts. the **controlplane** is the central server: it stores the state you want and tells agents what to do. an **agent** is a small program on each managed machine; it connects out to nats and does the work. **nats** is the message bus between them.

you pick which machines an operation runs on by the **facts** they report, such as their hostname, os, or a role you assign. there is no inventory file to keep in sync. every fleet operation fans out over nats in parallel, and re-running a config that is already applied is nearly free.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/dashboard-dark.png">
  <img width="1500" alt="the konfig dashboard: fleet health, converge activity per host, and the fleet by status, os and architecture" src="./assets/dashboard-light.png">
</picture>

here is a config that installs traefik, writes its config file, and keeps the service running:

```hcl
// pinned, so an upgrade somebody applied by hand is drift
package "traefik" {
  version = "3.7.13"
  ensure  = "present"
}

// content from the org file store, converged with its mode and ownership
file "traefik_config" {
  path   = "/etc/traefik/traefik.yml"
  source = "konfig://traefik.yml"
  mode   = "0644"
  owner  = "root"
  group  = "root"
  require = [
    package.traefik
  ]
}

// restart when the config changes, and come back after a reboot
service "traefik" {
  ensure  = "running"
  enabled = true
  watch = [
    file.traefik_config
  ]
}
```

applying this config **converges** each machine: konfig installs what is missing and fixes anything that has drifted from the desired state. converging is safe to repeat as often as you like.

## highlights

konfig converges sixteen kinds of resource: `file`, `package`, `service`, `command`, `user`, `group`, `cron`, `git`, `archive`, `sysctl`, `mount`, `kernel_module`, `line_in_file`, `block_in_file`, `pkgrepo`, and `systemd_unit`. each one is checked before it is touched, so a converge that finds nothing to do costs almost nothing. a `package` can pin a `version` and a `service` can say whether it starts at boot, which means an upgrade somebody applied by hand and a unit somebody disabled are both drift, and both are corrected on the next run. `require`, `watch`, `on_changes`, and `on_fail` order the run and drive what follows a change, like restarting a service when its config file moves, or rolling back when one fails. guards - `creates`, `unless`, and `only_if` - sit on every kind rather than only on `command`, and a satisfied guard is an unchanged no-op rather than a skip.

config lives in git and nowhere else. an org points at a repository, and one `konfig.hcl` declares its profiles, values, and modules alongside its reactors, orchestrations, schedules, and ssh inventory; the controlplane reconciles the org to match on every sync. none of it can be written over the api or the console, so there is no second source of truth to drift from: delete a block and the object goes with it. which hosts a profile applies to is decided by the facts they report rather than by a list you keep, so a machine picks up the right config by existing. values keep shared data out of the documents that use it, and modules make a bundle of config reusable with parameters.

because git is the source of truth, a change can be reviewed before it lands. `konfig plan --ref my-branch` clones the branch, renders what every host would get through the same code path a converge uses, and reports the difference against what each one was actually last sent - one line per resource, per host, dispatching nothing. it exits non-zero when the branch would change something, so a pull request either says "no config drift" and proves it or waits for somebody to read the plan. the report names resources and never their contents, which is what makes it safe to paste into a pull request even when a change touches a sealed value.

anything you can declare, you can also run right now. `konfig run --fact role=edge command '...'` reaches the fleet over nats, streaming each result as it lands and rolling out in batches if you ask it to. across 1000 agents the first host has its task in about 8 ms and the last in about 1.6 seconds, which is how long the controlplane takes to write a thousand task rows and publish a thousand messages; a converge, which renders per-host state on the way, takes about 2.8 seconds. the same run across 100 agents is 8 ms and 170 ms. reproduce it with `make bench BENCH_FLAGS="-agents 1000 -runs 3"`, which stands up a throwaway postgres and nats and prints every sample. the figures above are medians of three runs on an m-series laptop, so treat them as a shape rather than a specification. simulated agents in one process share a single nats connection, so this is konfig's own fan-out and not what a thousand real sockets cost the broker. machines that cannot run an agent are reached over ssh and join the same fan-out.

the fleet can also act on its own. a beacon watches one condition on a host and emits an event when it changes; a reactor turns that event into a converge, a function call, or a webhook, with no human in the loop. `./demonstration/demonstration.sh` kills traefik on a host and watches konfig put it back, hands-free, in three to six seconds. it is self-contained: a clone, docker and curl are all it needs. for work that has to happen in order across different tiers, an orchestration runs its steps in sequence ("migrate the database, then rolling-restart the web tier"), gated on each other and batched, and a schedule fires one on a cron. every one of those events is published on nats for your own systems to read, so shipping results into elasticsearch or paging on a failed converge is a subscription rather than an in-tree returner plugin and an agent redeploy - [`examples/event-consumer/`](examples/event-consumer/) is a runnable one to fork.

every fleet action leaves a record. `konfig jobs` lists every fan-out and what triggered it, whether that was a person, a schedule, a reactor, or an orchestration step, and one that is still rolling out can be cancelled before its next wave or re-run against only the hosts that failed it. `konfig audit` answers who did what to which hosts, keeping a refusal distinct from a failure, because a rejected attempt at a fleet-wide command is the more interesting entry. each agent enrols with a keypair it generates on first boot and is issued a credential of its own, so the organisation's enrolment token stops being a way to speak as any host in the fleet, and revoking one machine no longer means rotating every other.

secrets can live in the same repository as everything else. `konfig seal` encrypts a value to the org's public key and prints an `ENC[...]` string that is safe to commit; the controlplane opens it only while rendering a host's state, never over the api, and scrubs it from the reports that come back. `env://` and `file://` references reach a secret manager you already run, limited to what the deployment allows.

konfig reports exposure without pretending to audit. `konfig run query packages` collects what each host actually has installed, and `konfig vulnerabilities` matches that inventory against advisory data, always beside its own coverage - an answer over nine of a thousand hosts is not a statement about the fleet, and it says so rather than reading as a clean one. the whole feature is off unless a deployment turns it on, because asking sends the fleet's package names and versions to a third party. a config repo also checks itself: `konfig validate` and `konfig fmt` run with no controlplane at all, and the bundled [github action](.github/actions/config-check/) runs both, plans the pull request, and comments the result, while `/metrics` is prometheus exposition for the controlplane and the fleet.

the agent stays small and quiet: about 8 MB on disk, 10 MB resident, one outbound nats connection and no listening port, so a managed machine needs no inbound firewall rule. re-applying config it already matches costs around 20 µs instead of 800, and every command it runs has a deadline, so a package manager waiting on a lock cannot quietly take a host out of the fleet. you drive all of it from a cli, an http api, or a web console that shows what each host is running, where every resource came from, and what changed the last time it converged.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/agent-dark.png">
  <img width="1500" alt="an agent in the konfig console: its facts, the profiles that apply to it, and its last converge" src="./assets/agent-light.png">
</picture>

## quickstart

you need docker with the compose plugin and make. `make stack.up` builds and
starts the controlplane, nats, postgres, the web console and three agents, with
the roles `application`, `database` and `monitoring`, and seeds an example
organisation you sign in to as `admin` / `admin`. the first run also writes
generated secrets into `.env`. the stack runs in the foreground, so use a
second terminal for everything after it.

```sh
make stack.up
```

```sh
curl -i localhost:10720/health    # HTTP/1.1 200 OK
```

the api is on `localhost:10720` and the console on
[localhost:5173](http://localhost:5173). `make stack.down` stops the stack.

the cli is a separate binary, and the stack does not install it. build it from
the clone, install it with go, or download a release binary (linux or macos,
amd64 or arm64):

```sh
# from the clone: make build puts controlplane, agent and konfig in bin/
make build && sudo install bin/konfig /usr/local/bin/

# with go
go install github.com/kontrolplane/konfig/cmd/konfig@latest

# a release binary
os=$(uname -s | tr A-Z a-z); arch=$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
curl -fsSL -o konfig "https://github.com/kontrolplane/konfig/releases/latest/download/konfig-$os-$arch"
chmod +x konfig && sudo mv konfig /usr/local/bin/
```

each release also has `.deb` and `.rpm` packages of the cli, and a `SHA256SUMS`
to check the download against.

the cli defaults to `http://localhost:8080`, so give it the compose port when
you sign in. `konfig login` saves the endpoint and the token, and later commands
use them.

```sh
konfig login --endpoint http://localhost:10720 --user admin --password admin
```

list the agents, push a config document to one of them, and run a command on
every agent with a given role:

```sh
konfig agents

cat > motd.hcl <<'EOF'
file "motd" {
  path    = "/etc/motd"
  content = "managed by konfig\n"
}
EOF
konfig apply -f motd.hcl --agent kontrolplane-application-01

konfig run --fact role=application command 'cat /etc/motd'
```

every cli command is an http call. the same apply with curl, using the session
cookie that login sets:

```sh
curl -c cookies -u admin:admin -X POST localhost:10720/authentication/login
curl -b cookies -X POST localhost:10720/agents/kontrolplane-application-01/apply --data-binary @motd.hcl
```

### the self-heal demonstration

one command, no configuration and no external config repo. it brings up nats,
postgres, the controlplane and one host running a stand-in traefik service,
kills the service, and waits for konfig to notice and start it again.

```sh
./demonstration/demonstration.sh          # the scripted self-heal, ~45s from cold
./demonstration/demonstration.sh up       # the same stack, left running to drive by hand
./demonstration/demonstration.sh down     # tear it down
```

this is a separate compose project with its api on `localhost:8080`, so after
`up`, sign in to it with:

```sh
konfig login --endpoint http://localhost:8080 --user admin --password admin
```

the config it converges is in the tree at
[`demonstration/konfig-state/`](demonstration/konfig-state/): a `konfig.hcl`
declaring the profile and the reactor, and a document declaring the traefik
file, service and beacon. the controlplane clones it from git, the same way a
deployment clones yours.

### on a real host

each [release](https://github.com/kontrolplane/konfig/releases/latest) has
`konfig-agent` packages for amd64 and arm64: a `.deb` for apt on debian and
ubuntu, and an `.rpm` for dnf on rhel, fedora and rocky.

```sh
apt install ./konfig-agent_<version>_amd64.deb
dnf install ./konfig-agent-<version>-1.x86_64.rpm
```

the package installs `/usr/bin/konfig-agent`, a systemd unit, and
`/etc/konfig/agent.env` at `0600` with every setting commented out. it does not
start the agent, because an agent with no enrolment details can only fail. set
the two required values in `agent.env` first:

```sh
NATS_URL=nats://agent:<password>@<nats-host>:4222
AGENT_TOKEN=<enrolment token>
```

against the compose stack, the password is `NATS_AGENT_PASSWORD` in `.env` and
`konfig agent-token` prints the enrolment token. the comments in `agent.env`
cover the optional settings. then start the agent and follow its log:

```sh
systemctl enable --now konfig-agent
journalctl -u konfig-agent -f
```

on a host without apt or dnf, `install.sh` downloads the agent to
`/usr/local/bin`, checks it against the release's `SHA256SUMS`, writes
`/etc/konfig/agent.env`, and starts the unit where systemd is present:

```sh
curl -fsSL https://raw.githubusercontent.com/kontrolplane/konfig/main/install.sh | \
  KONFIG_NATS_URL=nats://agent:<password>@<nats-host>:4222 KONFIG_AGENT_TOKEN=<enrolment token> sh
```

once a host runs the packaged agent, konfig upgrades it like any other package:
`package "konfig-agent" { version = "1.2.0" }`, with the version spelled as the
package spells it, without a leading `v`. how to roll that across a fleet
without taking it down, and what else a deployment needs after day one (upgrade
ordering, backups, secret rotation, rollback, capacity), is in
[docs/operations.md](docs/operations.md).

## how it works

the **controlplane** is the server. it syncs each org's config from git, keeps its state in postgres, renders what every host should get, and dispatches work over nats. it serves the http api on `PORT` (8080 by default; compose publishes it on 10720). the `konfig` cli and the react web console both use that api, and the `console` binary only serves the console's static files.

the **agent** runs on each managed machine. it dials nats (4222 by default) and holds that one connection, with no listening port, so a managed machine needs no inbound firewall rule. hosts that cannot run an agent are reached over ssh instead: the controlplane copies the agent binary to the host and runs it there as a one-shot applier.

```text
cli · console · http api        git repo: konfig.hcl, files/
           │                                 │
           │ http                            │ poll every 2m, or webhook
           ▼                                 ▼
┌────────────────────────────────────────────────┐   ┌──────────┐
│                  controlplane                  │──►│ postgres │
│  git sync · render · drift · jobs · reactors · │   └──────────┘
│  orchestrations · schedules                    │
└──────────────┬──────────────────────────┬──────┘
               │ nats                     │ ssh
               │                          ▼
        ┌──────┴──────┐          ┌───────────────────────┐
        │    nats     │          │       ssh hosts       │
        └──────┬──────┘          │  (no resident agent)  │
               │                 └───────────────────────┘
      ┌────────┼────────┐
      │        │        │
    agent    agent    agent      one outbound connection each,
                                 no listening port
```

the nats subjects:

| subject | pattern | direction | carries |
| ------- | ------- | --------- | ------- |
| `agents.enrol` | request/reply | agent → controlplane | the enrolment token and the agent's public key; a credential back |
| `agent.<id>` | publish | controlplane → agent | tasks and fact requests |
| `controlplane` | publish | agent → controlplane | registrations, heartbeats, task acks and results, beacon events |
| `artifacts.get` | request/reply | agent → controlplane | file content, fetched by hash |
| `events.<org>.<category>.<name>` | publish | controlplane → any subscriber | fleet events; when the broker has jetstream, the last 24 hours (up to 10,000) are kept for replay |

every controlplane subscription joins the `controlplane` queue group, so replicas share the work instead of each handling every message. [`packaging/nats/nats.conf`](packaging/nats/nats.conf) limits agents to publishing on `controlplane`, `artifacts.get` and `agents.enrol`.

## project status

pre-1.0. the controlplane, agent, cli and web console are built, along with git sync, plans, sealed secrets, beacons and reactors, orchestrations and schedules, agentless hosts over ssh, and deb and rpm packages. known gaps, described in [docs/operations.md](docs/operations.md) and [`nats.conf`](packaging/nats/nats.conf):

- each controlplane replica runs its own drift sweep and git sync, so a second replica doubles that work.
- the events stream is held in memory, so a nats restart empties it.
- all agents share one nats credential, so one agent can still subscribe to another's `agent.<id>`.

a config repo that parses on one release keeps parsing on every later one until the next major ([CONTRIBUTING.md](CONTRIBUTING.md) has the rule). the http api and the nats protocol can change in any release, so upgrade the controlplane before the agents ([why](docs/operations.md#upgrade-ordering)).

## contributing

see [CONTRIBUTING.md](CONTRIBUTING.md) and the [code of conduct](CODE_OF_CONDUCT.md). report security issues privately as [SECURITY.md](SECURITY.md) describes, not in a public issue.

## license

[MIT](LICENSE) © kontrolplane. the konfig and kontrolplane names and logos are reserved, as the note at the end of [LICENSE](LICENSE) says. third-party components and what they require are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## contributors

[//]: kontrolplane/generate-contributors-list

<a href="https://github.com/levivannoort"><img src="https://avatars.githubusercontent.com/u/73097785?v=4" title="levivannoort" width="50" height="50"></a>

[//]: kontrolplane/generate-contributors-list

</br>

<p align="center">
  <img width="1500" alt="" src="./assets/kontrolplane-footer.svg">
</p>
