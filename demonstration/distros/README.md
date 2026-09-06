# multi-distro test harness

brings up nats, a memory-mode (no-auth) controlplane, and **two agents each**
for debian, alpine, and fedora: six agents on their native base images, each
with its own package manager and init system. use it to check that the agent,
its facts, and `package`/`service` resources behave across distros.

## run it

```sh
docker compose -f demonstration/distros/compose.yaml -p konfig-distros up -d --build
docker compose -f demonstration/distros/compose.yaml -p konfig-distros down          # tear down
```

the controlplane runs without a database, so the cli needs no token:

```sh
konfig agents --endpoint http://localhost:8091
```

## the fleet

each distro's two agents differ by a `role` fact (`web` / `db`), so you can
target across distros or within one:

| agent | distro | package_manager | init |
|-------|--------|-----------------|------|
| `debian-web` / `debian-db` | debian | apt-get | service (sysv) |
| `alpine-web` / `alpine-db` | alpine | apk | rc-service (openrc) |
| `fedora-web` / `fedora-db` | fedora | dnf | (none) |

## targeting by facts

```sh
E=http://localhost:8091
konfig run --endpoint $E --fact distro=alpine ping     # both alpine agents
konfig run --endpoint $E --fact role=web ping          # one agent per distro
konfig run --endpoint $E --fact role=db package curl    # apt / apk / dnf, all at once
```

agents report `distro`, `distro_version`, `kernel`, `cpus`, `package_manager`,
and `init` automatically, which is what makes this targeting work.

## caveats

- **fedora has no init system here** (`init` fact is absent), because systemd
  must run as pid 1; that needs a privileged container. `package`, `file`, and
  facts work on fedora; `service` resources do not. run the agent on a real
  systemd host to manage fedora services.
- **alpine `service`** needs an openrc init script for the service in question;
  `rc-service` and the openrc runtime are set up, but a bare binary still needs
  its own init script (as the self-healing demonstration in `demonstration/` provides for sysv).
- this harness is no-auth (no postgres), so profiles/reactors/orchestrations/
  schedules (org-scoped) aren't exercised here, so use the auth stack for those.
