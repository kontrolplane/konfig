# multi-distro test harness

brings up nats, a controlplane, and **two agents each** for debian, alpine, and
fedora: six agents on their native base images, each with its own package
manager and init arrangement. use it to check that the agent, its facts, and
`package`/`service` resources behave across distros.

this is the harness for *portability*. for the self-heal loop - beacon, reactor,
converge - use `demonstration/` one directory up, which is self-contained and
runs with one command.

## known broken

**the controlplane in `compose.yaml` cannot start.** it is configured without a
database, which used to mean "memory mode"; `internal/controlplane/main.go:3562-3566`
now makes `DATABASE_URL` mandatory and exits 1 without it:

```go
databaseURL := os.Getenv("DATABASE_URL")
if databaseURL == "" {
    slog.Error("DATABASE_URL is required (postgres); see compose.yaml for a local one")
    return 1
}
```

so `up -d` builds six agent images, starts them, and leaves them talking to a
controlplane that is not there. fixing it means giving this harness the same
postgres + basic-auth + seed shape `demonstration/compose.yaml` already has, and
then `konfig login` rather than the token-free CLI calls below. until that lands,
treat everything after this section as a description of the intent.

**the debian agents are also mis-wired.** `agent.debian.Dockerfile` boots systemd
as pid 1 and says "the compose service runs it privileged with a tmpfs on /run
(see compose.yaml)" - but `compose.yaml` gives those two services no `privileged`,
no tmpfs, and no `tty: true`, which `konfig-agent.service` needs for its
`StandardOutput=journal+console` to reach `docker logs` at all.

## run it

```sh
docker compose -f demonstration/distros/compose.yaml -p konfig-distros up -d --build
docker compose -f demonstration/distros/compose.yaml -p konfig-distros down          # tear down
```

```sh
konfig agents --endpoint http://localhost:8091
```

## the fleet

each distro's two agents differ by a `role` fact (`web` / `db`), so you can
target across distros or within one. the three images differ in more than the
package manager, and the init column is where it matters:

| agent | image | package_manager | init | how the agent runs |
|-------|-------|-----------------|------|--------------------|
| `debian-web` / `debian-db` | `debian:bookworm-20260824-slim` | apt-get | systemd | pid 1 is `/sbin/init`; the agent is a systemd unit (`konfig-agent.service`), so it survives its own restart the way a real host does. needs a privileged container. |
| `alpine-web` / `alpine-db` | `alpine:3.22` | apk | openrc (`rc-service`) | the agent is pid 1. openrc's runtime is laid down by the CMD (`/run/openrc/softlevel`) rather than by a real boot, so `rc-service` works without privilege - at the cost of not showing the agent surviving a restart. |
| `fedora-web` / `fedora-db` | `fedora:44` | dnf | *(none)* | the agent is pid 1 and there is no init system at all. |

the debian image is the only one that boots an init system for real, and it is
the only one that therefore needs `privileged: true`. that trade - a faithful
host versus a container that starts anywhere - is why the three images are
deliberately not the same shape, and it is spelled out in each Dockerfile's
header comment.

## targeting by facts

```sh
E=http://localhost:8091
konfig run --endpoint $E --fact distro=alpine ping     # both alpine agents
konfig run --endpoint $E --fact role=web ping          # one agent per distro
konfig run --endpoint $E --fact role=db package curl    # apt / apk / dnf, all at once
```

agents report `distro`, `distro_version`, `kernel`, `cpus`, `package_manager`,
and `init` automatically, which is what makes this targeting work. only `role`
is set by hand, through `AGENT_FACTS` in `compose.yaml`.

## caveats

- **fedora has no init system here** (`init` fact is absent), because systemd
  must run as pid 1; that needs a privileged container. `package`, `file`, and
  facts work on fedora; `service` resources do not. run the agent on a real
  systemd host to manage fedora services.
- **alpine `service`** needs an openrc init script for the service in question;
  `rc-service` and the openrc runtime are set up, but a bare binary still needs
  its own init script (as the self-healing demonstration in `demonstration/`
  provides for sysv).
- **no org-scoped objects are exercised here.** profiles, reactors,
  orchestrations and schedules all belong to an organisation, and this harness
  was built without one. `demonstration/` is the stack that has them: it seeds an
  org and ships its own config repo at `demonstration/konfig-state`.
