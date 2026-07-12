# Multi-distro test harness

Brings up NATS, a memory-mode (no-auth) controlplane, and **two agents each**
for Debian, Alpine, and Fedora — six agents on their native base images, each
with its own package manager and init system. Use it to check that the agent,
its facts, and `package`/`service` resources behave across distros.

## Run it

```sh
docker compose -f demonstration/distros/compose.yaml -p konfig-distros up -d --build
docker compose -f demonstration/distros/compose.yaml -p konfig-distros down          # tear down
```

The controlplane runs without a database, so the CLI needs no token:

```sh
konfig agents --endpoint http://localhost:8091
```

## The fleet

Each distro's two agents differ by a `role` fact (`web` / `db`), so you can
target across distros or within one:

| agent | distro | package_manager | init |
|-------|--------|-----------------|------|
| `debian-web` / `debian-db` | debian | apt-get | service (SysV) |
| `alpine-web` / `alpine-db` | alpine | apk | rc-service (OpenRC) |
| `fedora-web` / `fedora-db` | fedora | dnf | — (none) |

## Targeting by facts

```sh
E=http://localhost:8091
konfig run --endpoint $E --fact distro=alpine ping     # both alpine agents
konfig run --endpoint $E --fact role=web ping          # one agent per distro
konfig run --endpoint $E --fact role=db package curl    # apt / apk / dnf, all at once
```

Agents report `distro`, `distro_version`, `kernel`, `cpus`, `package_manager`,
and `init` automatically (see [configuration](../../docs/configuration.md#variables)),
which is what makes this targeting work.

## Caveats

- **Fedora has no init system here** (`init` fact is absent), because systemd
  must run as PID 1 — that needs a privileged container. `package`, `file`, and
  facts work on Fedora; `service` resources do not. Run the agent on a real
  systemd host to manage Fedora services.
- **Alpine `service`** needs an OpenRC init script for the service in question;
  `rc-service` and the OpenRC runtime are set up, but a bare binary still needs
  its own init script (as the [self-healing demonstration](../../docs/demonstration.md) provides for SysV).
- This harness is no-auth (no postgres), so profiles/reactors/orchestrations/
  schedules (org-scoped) aren't exercised here — use the auth stack for those.
