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

Applying this config **converges** each machine: konfig installs what is missing and fixes anything that has drifted from the desired state. Converging is safe to repeat as often as you like.

## highlights

konfig converges sixteen kinds of resource: `file`, `package`, `service`, `command`, `user`, `group`, `cron`, `git`, `archive`, `sysctl`, `mount`, `kernel_module`, `line_in_file`, `block_in_file`, `pkgrepo`, and `systemd_unit`. Each one is checked before it is touched, so a converge that finds nothing to do costs almost nothing. A `package` can pin a `version` and a `service` can say whether it starts at boot, which means an upgrade somebody applied by hand and a unit somebody disabled are both drift, and both are corrected on the next run. `require`, `watch`, `on_changes`, and `on_fail` order the run and drive what follows a change, like restarting a service when its config file moves, or rolling back when one fails. Guards - `creates`, `unless`, and `only_if` - sit on every kind rather than only on `command`, and a satisfied guard is an unchanged no-op rather than a skip.

Config lives in git and nowhere else. An org points at a repository, and one `konfig.hcl` declares its profiles, values, and modules alongside its reactors, orchestrations, schedules, and ssh inventory; the controlplane reconciles the org to match on every sync. None of it can be written over the API or the console, so there is no second source of truth to drift from: delete a block and the object goes with it. Which hosts a profile applies to is decided by the facts they report rather than by a list you keep, so a machine picks up the right config by existing. Values keep shared data out of the documents that use it, and modules make a bundle of config reusable with parameters.

Because git is the source of truth, a change can be reviewed before it lands. `konfig plan --ref my-branch` clones the branch, renders what every host would get through the same code path a converge uses, and reports the difference against what each one was actually last sent - one line per resource, per host, dispatching nothing. It exits non-zero when the branch would change something, so a pull request either says "no config drift" and proves it or waits for somebody to read the plan. The report names resources and never their contents, which is what makes it safe to paste into a pull request even when a change touches a sealed value.

Anything you can declare, you can also run right now. `konfig run --fact role=edge command '...'` reaches the fleet over NATS, streaming each result as it lands and rolling out in batches if you ask it to. Across 1000 agents the first result arrives in about 20 ms and the job finishes in about 130 ms, roughly 20 ms more than the same run across 100. Machines that cannot run an agent are reached over SSH and join the same fan-out.

The fleet can also act on its own. A beacon watches one condition on a host and emits an event when it changes; a reactor turns that event into a converge, a function call, or a webhook, with no human in the loop. `demonstration/` kills Traefik on a real host and watches konfig put it back in about a second. For work that has to happen in order across different tiers, an orchestration runs its steps in sequence ("migrate the database, then rolling-restart the web tier"), gated on each other and batched, and a schedule fires one on a cron.

Every fleet action leaves a record. `konfig jobs` lists every fan-out and what triggered it, whether that was a person, a schedule, a reactor, or an orchestration step, and one that is still rolling out can be cancelled before its next wave or re-run against only the hosts that failed it. `konfig audit` answers who did what to which hosts, keeping a refusal distinct from a failure, because a rejected attempt at a fleet-wide command is the more interesting entry. Each agent enrols with a keypair it generates on first boot and is issued a credential of its own, so the organisation's enrolment token stops being a way to speak as any host in the fleet, and revoking one machine no longer means rotating every other.

Secrets can live in the same repository as everything else. `konfig seal` encrypts a value to the org's public key and prints an `ENC[...]` string that is safe to commit; the controlplane opens it only while rendering a host's state, never over the API, and scrubs it from the reports that come back. `env://` and `file://` references reach a secret manager you already run, limited to what the deployment allows.

konfig reports exposure without pretending to audit. `konfig run query packages` collects what each host actually has installed, and `konfig vulnerabilities` matches that inventory against advisory data, always beside its own coverage - an answer over nine of a thousand hosts is not a statement about the fleet, and it says so rather than reading as a clean one. The whole feature is off unless a deployment turns it on, because asking sends the fleet's package names and versions to a third party. A config repo also checks itself: `konfig validate` and `konfig fmt` run with no controlplane at all, and the bundled GitHub Action runs both, plans the pull request, and comments the result, while `/metrics` is Prometheus exposition for the controlplane and the fleet.

The agent stays small and quiet: about 7.5 MB on disk, 10 MB resident, one outbound NATS connection and no listening port, so a managed machine needs no inbound firewall rule. Re-applying config it already matches costs around 20 µs instead of 800, and every command it runs has a deadline, so a package manager waiting on a lock cannot quietly take a host out of the fleet. You drive all of it from a CLI, an HTTP API, or a web console that shows what each host is running, where every resource came from, and what changed the last time it converged.

## quickstart

`make stack.up` brings up the controlplane, an agent, NATS, PostgreSQL and the
web client, seeded with an example organisation. The health endpoint answers
`200 OK`, and the web UI signs in as `admin` / `admin`.

```sh
make stack.up
curl localhost:10720/health
open http://localhost:5173
```

The CLI talks to the same API. It defaults to `:8080`, so point it at the port
compose publishes and sign in once - the token is saved for you.

```sh
export KONFIG_ENDPOINT=http://localhost:10720
konfig login --user admin --password admin
```

From there: list who is enrolled, push a config document to one agent, or run a
command across the fleet.

```sh
konfig agents
konfig apply -f config.hcl --agent <agent-id>
konfig run --fact role=edge command 'systemctl reload traefik'
```

Everything the CLI does is an HTTP call, so that apply is also
`curl -X POST "localhost:10720/agents/<agent-id>/apply" --data-binary @config.hcl`.

### on a real host

Take a `.deb` or `.rpm` from the
[latest release](https://github.com/kontrolplane/konfig/releases/latest) - `apt`
on debian and ubuntu, `dnf` on rhel, fedora and rocky - or use the one-liner in
`install.sh` where a package manager is not what you have.

```sh
apt install ./konfig-agent_<version>_amd64.deb
dnf install ./konfig-agent-<version>-1.x86_64.rpm
```

The package installs the binary, a systemd unit, and an empty `agent.env` at
`0600`. It does not start the agent, because an agent with no enrolment details
can only fail: put those in `/etc/konfig/agent.env` first, then start it.

```sh
systemctl enable --now konfig-agent
```

Upgrading is `package "konfig-agent" { version = "..." }` - the one binary
konfig could not previously manage was its own.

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

konfig is pre-1.0 and under active development. Interfaces may still change between releases.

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
