# multi-distro test harness

brings up nats, a controlplane, and **two agents each** for debian, alpine, and
fedora: six agents on their native base images, each with its own package
manager and init arrangement. use it to check that the agent, its facts, and
`package`/`service` resources behave the same across distros.

this harness is for *portability*. for the self-heal loop (beacon, reactor,
converge) use `demonstration/` one directory up: it is self-contained and runs
with one command, `./demonstration/demonstration.sh`.

## known broken

**the controlplane in `compose.yaml` cannot start.** it is configured without a
database, which used to mean "memory mode". the controlplane's startup in
`internal/controlplane/main.go` now requires `DATABASE_URL` and exits 1 without
it:

```go
databaseURL := os.Getenv("DATABASE_URL")
if databaseURL == "" {
    slog.Error("DATABASE_URL is required (postgres); see compose.yaml for a local one")
    return 1
}
```

so `up -d` builds the images and starts six agents that talk to a controlplane
that is not there. the fix is to give this harness the shape
`demonstration/compose.yaml` already has: postgres, a basic-auth user, an org
seeded from SQL, and an `AGENT_TOKEN` on each agent to enrol with (none of the
agents here set one). the CLI calls below would then need `konfig login` first,
since they assume a controlplane with no auth. until that lands, read everything
after this section as the intent, not as something that works.

**the debian agents are also mis-wired.** `agent.debian.Dockerfile` boots systemd
as pid 1 and says "the compose service runs it privileged with a tmpfs on /run
(see compose.yaml)". `compose.yaml` gives those two services no `privileged`, no
tmpfs, and no `tty: true`. `konfig-agent.service` needs the tty for its
`StandardOutput=journal+console` to reach `docker logs` at all.

## run it

```sh
docker compose -f demonstration/distros/compose.yaml -p konfig-distros up -d --build
docker compose -f demonstration/distros/compose.yaml -p konfig-distros down          # tear down
```

the controlplane is published on `localhost:8091`:

```sh
konfig agents --endpoint http://localhost:8091
```

## the fleet

each distro's two agents differ by a `role` fact (`web` / `db`), so you can
target across distros or within one. the three images differ in more than the
package manager, and the init arrangement is the difference that matters:

| agent | image | `package_manager` | `init` | how the agent runs |
|-------|-------|-------------------|--------|--------------------|
| `debian-web` / `debian-db` | `debian:bookworm-20260824-slim` | `apt-get` | `systemctl` (systemd) | pid 1 is `/sbin/init` and the agent is a systemd unit (`konfig-agent.service`, `Restart=always`), so it survives its own restart the way it would on a real host. needs a privileged container. |
| `alpine-web` / `alpine-db` | `alpine:3.22` | `apk` | `rc-service` (openrc) | the agent is pid 1. the CMD lays down openrc's runtime (`/run/openrc/softlevel`) instead of a real boot, so `rc-service` works without privilege, but the image cannot show the agent surviving its own restart. |
| `fedora-web` / `fedora-db` | `fedora:44` | `dnf` | *(absent)* | the agent is pid 1 and there is no init system. |

the `package_manager` and `init` columns are the fact values the agent reports.

debian is the only image that boots an init system for real, so it is the only
one that needs `privileged: true`. that trade, a faithful host against a
container that starts anywhere, is why the three images are deliberately
different shapes. each Dockerfile's header comment explains its choice.

## targeting by facts

```sh
E=http://localhost:8091
konfig run --endpoint $E --fact distro=alpine ping       # both alpine agents
konfig run --endpoint $E --fact role=web ping            # one agent per distro
konfig run --endpoint $E --fact role=db package curl     # apt-get / apk / dnf, all at once
```

agents report `distro`, `distro_version`, `kernel`, `cpus`, `package_manager`,
and `init` on their own, which is what makes this targeting work. only `role`
is set by hand, through `AGENT_FACTS` in `compose.yaml`.

## caveats

- **fedora has no init system here**, so the `init` fact is absent. systemd has
  to run as pid 1, which needs a privileged container. `package`, `file`, and
  facts work on fedora; `service` resources do not. run the agent on a real
  systemd host to manage fedora services.
- **alpine `service` resources** need an openrc init script for the service in
  question. `rc-service` and the openrc runtime are set up, but a bare binary
  still needs its own init script, the way `demonstration/traefik.init` provides
  one for sysv.
- **no org-scoped objects are exercised here.** profiles, reactors,
  orchestrations and schedules all belong to an organisation, and this harness
  has none. `demonstration/` is the stack that does: it seeds an org and ships
  its own config repo at `demonstration/konfig-state`.
