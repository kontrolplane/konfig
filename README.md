<p align="center">
  <h1 align="center">
    <a href="https://kontrolplane.dev">
      <img width="1500" alt="kontrolplane header" src="./assets/kontrolplane-header.svg">
    </a>
  </h1>
</p>

`konfig` manages configuration and runs commands across fleets of machines. you declare the state you want, and konfig makes each machine match it. you can also run a command on many machines at once.

---

konfig has three parts. the **controlplane** is the central server, the brain that stores what you want and talks to agents. an **agent** is a small program on each managed machine. it connects out to the controlplane and does the work. **nats** is the message bus between them.

you pick which machines an operation runs on by the **facts** they report, such as their hostname, os, or a role you assign. there is no inventory file to keep in sync. every fleet operation fans out over nats in parallel, and re-running a config that is already applied is nearly free.

<img width="1509" height="851" alt="dashboard overview kontrolplane/konfig" src="https://github.com/user-attachments/assets/7b6a6945-563d-42f6-83c3-192cbfce86b7" />

here is a config that installs traefik, writes its config file, and keeps the service running:

```hcl
// pinned, so an upgrade somebody applied by hand is drift
package "traefik" {
  version = "v3.7.13"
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

anything you can declare, you can also run right now. `konfig run --fact role=edge command '...'` reaches the fleet over nats, streaming each result as it lands and rolling out in batches if you ask it to. across 1000 agents the first host has its task in about 8 ms and the last in about 1.6 seconds, which is how long the controlplane takes to write a thousand task rows and publish a thousand messages; a converge, which renders per-host state on the way, takes about 2.8 seconds. the same run across 100 agents is 8 ms and 170 ms. reproduce it with `make bench BENCH_FLAGS="-agents 1000"`, which stands up a throwaway postgres and nats and prints every sample - the figures above are the medians of three on an m-series laptop, so treat them as a shape rather than a specification. simulated agents in one process share a single nats connection, so this is konfig's own fan-out and not what a thousand real sockets cost the broker. machines that cannot run an agent are reached over ssh and join the same fan-out.

the fleet can also act on its own. a beacon watches one condition on a host and emits an event when it changes; a reactor turns that event into a converge, a function call, or a webhook, with no human in the loop. `./demonstration/demonstration.sh` kills traefik on a host and watches konfig put it back, hands-free, in three to six seconds - it is self-contained, so a clean clone and docker are the only things it needs. for work that has to happen in order across different tiers, an orchestration runs its steps in sequence ("migrate the database, then rolling-restart the web tier"), gated on each other and batched, and a schedule fires one on a cron. every one of those events is published on nats for your own systems to read, so shipping results into elasticsearch or paging on a failed converge is a subscription rather than an in-tree returner plugin and an agent redeploy - [`examples/event-consumer/`](examples/event-consumer/) is a runnable one to fork.

every fleet action leaves a record. `konfig jobs` lists every fan-out and what triggered it, whether that was a person, a schedule, a reactor, or an orchestration step, and one that is still rolling out can be cancelled before its next wave or re-run against only the hosts that failed it. `konfig audit` answers who did what to which hosts, keeping a refusal distinct from a failure, because a rejected attempt at a fleet-wide command is the more interesting entry. each agent enrols with a keypair it generates on first boot and is issued a credential of its own, so the organisation's enrolment token stops being a way to speak as any host in the fleet, and revoking one machine no longer means rotating every other.

secrets can live in the same repository as everything else. `konfig seal` encrypts a value to the org's public key and prints an `ENC[...]` string that is safe to commit; the controlplane opens it only while rendering a host's state, never over the api, and scrubs it from the reports that come back. `env://` and `file://` references reach a secret manager you already run, limited to what the deployment allows.

konfig reports exposure without pretending to audit. `konfig run query packages` collects what each host actually has installed, and `konfig vulnerabilities` matches that inventory against advisory data, always beside its own coverage - an answer over nine of a thousand hosts is not a statement about the fleet, and it says so rather than reading as a clean one. the whole feature is off unless a deployment turns it on, because asking sends the fleet's package names and versions to a third party. a config repo also checks itself: `konfig validate` and `konfig fmt` run with no controlplane at all, and the bundled [github action](.github/actions/config-check/) runs both, plans the pull request, and comments the result, while `/metrics` is prometheus exposition for the controlplane and the fleet.

the agent stays small and quiet: about 7.5 MB on disk, 10 MB resident, one outbound nats connection and no listening port, so a managed machine needs no inbound firewall rule. re-applying config it already matches costs around 20 µs instead of 800, and every command it runs has a deadline, so a package manager waiting on a lock cannot quietly take a host out of the fleet. you drive all of it from a cli, an http api, or a web console that shows what each host is running, where every resource came from, and what changed the last time it converged.

## quickstart

`make stack.up` brings up the controlplane, an agent, nats, postgres and the
web client, seeded with an example organisation. the health endpoint answers
`200 OK`, and the web ui signs in as `admin` / `admin`.

```sh
make stack.up
curl localhost:10720/health
open http://localhost:5173
```

the cli is a separate binary, and the stack does not install it. from a clone,
`make build` puts it in `bin/`; otherwise take it from a release, or install the
package:

```sh
make build && sudo install bin/konfig /usr/local/bin/   # from a clone
go install github.com/kontrolplane/konfig/cmd/konfig@latest

# or a released binary (a deb and an rpm are published too)
os=$(uname -s | tr A-Z a-z); arch=$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
curl -fsSL -o konfig "https://github.com/kontrolplane/konfig/releases/latest/download/konfig-$os-$arch"
chmod +x konfig && sudo mv konfig /usr/local/bin/
```

it talks to the same api. it defaults to `:8080`, so point it at the port
compose publishes and sign in once - the token is saved for you.

```sh
export KONFIG_ENDPOINT=http://localhost:10720
konfig login --user admin --password admin
```

from there: list who is enrolled, push a config document to one agent, or run a
command across the fleet.

```sh
konfig agents
konfig apply -f config.hcl --agent <agent-id>
konfig run --fact role=edge command 'systemctl reload traefik'
```

everything the cli does is an http call, so that apply is also
`curl -X POST "localhost:10720/agents/<agent-id>/apply" --data-binary @config.hcl`.

### the self-heal demonstration

one command, no configuration, no external config repo: it brings up nats,
postgres, the controlplane, and one host running traefik, kills traefik, and
waits for konfig to notice and put it back.

```sh
./demonstration/demonstration.sh          # the scripted self-heal, ~45s from cold
./demonstration/demonstration.sh up       # the same stack, left running to drive by hand
./demonstration/demonstration.sh down     # tear it down
```

the config it converges is real and in the tree at
[`demonstration/konfig-state/`](demonstration/konfig-state/) - a `konfig.hcl`
declaring the profile and the reactor, and a document declaring the traefik file,
service and beacon. the stack clones it exactly as a deployment clones yours.

### on a real host

take a `.deb` or `.rpm` from the
[latest release](https://github.com/kontrolplane/konfig/releases/latest) - `apt`
on debian and ubuntu, `dnf` on rhel, fedora and rocky - or use the one-liner in
`install.sh` where a package manager is not what you have.

```sh
apt install ./konfig-agent_<version>_amd64.deb
dnf install ./konfig-agent-<version>-1.x86_64.rpm
```

the package installs the binary, a systemd unit, and an empty `agent.env` at
`0600`. it does not start the agent, because an agent with no enrolment details
can only fail: put those in `/etc/konfig/agent.env` first, then start it.

```sh
systemctl enable --now konfig-agent
```

upgrading is `package "konfig-agent" { version = "..." }` - the one binary
konfig could not previously manage was its own. how to roll that across a fleet
without taking it down, and everything else a deployment needs after day one -
upgrade ordering, backups, secret rotation, rollback, capacity - is in
[docs/operations.md](docs/operations.md).

## architecture

konfig is two go binaries: the **controlplane** and the **agent**. nats connects them, postgresql stores the controlplane's data, and a react web client sits on top. each agent holds a single outbound nats connection, so managed machines need no inbound ports.

```ascii
┌───────────────┐                                ┌───────────────┐
│ config in git │─── sync ──┐      ┌─────────────│  postgresql   │
└───────────────┘           │      │             └───────────────┘
                            ▼      │
┌───────────────┐       ┌──────────┴────┐        ┌───────────────┐       ┌───────────────┐
│ cli / console │ ────▶ │ controlplane  │ ─────▶ │     nats      │ ◀───▶ │    agents     │
└───────────────┘       └───────────────┘        └───────────────┘       └───────────────┘
```

## project status

konfig is pre-1.0 and under active development. interfaces may still change between releases.

## contributing

contributions are welcome. see [CONTRIBUTING.md](CONTRIBUTING.md) and our [code of conduct](CODE_OF_CONDUCT.md). for security issues, follow [SECURITY.md](SECURITY.md) rather than opening a public issue.

## license

[MIT](LICENSE) © kontrolplane. the konfig and kontrolplane names and logos are not covered by it - see the note at the foot of the licence. third-party components and their obligations are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## contributors

[//]: kontrolplane/generate-contributors-list

<a href="https://github.com/levivannoort"><img src="https://avatars.githubusercontent.com/u/73097785?v=4" title="levivannoort" width="50" height="50"></a>

[//]: kontrolplane/generate-contributors-list

</br>

<p align="center">
  <img width="1500" alt="kontrolplane footer" src="./assets/kontrolplane-footer.svg">
</p>
