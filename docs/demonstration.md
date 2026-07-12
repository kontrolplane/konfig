# Flagship demonstration: hands-free self-healing

A service crashes. Nobody is watching. konfig notices on its own and brings it
back — in about a second, with no human in the loop.

That is the whole demonstration: watch a service die, then watch konfig heal it
by itself. The same stack doubles as a local playground for [generic
testing](#generic-testing).

## How it works

```
1. beacon (on the agent) sees traefik stop
      │
      ▼
2. it publishes a beacon.service_down event  (onto the fleet event stream)
      │
      ▼
3. a reactor matches that event and re-converges the agent
      │
      ▼
4. desired state says traefik must run → the agent restarts it
```

Three moving parts do the work, and none of them are demonstration-specific:

- a [beacon](events.md#beacons) watches the service and reports when it stops.
- a [fleet event](events.md) carries that report across the fleet.
- a [reactor](events.md#reactors) reacts to the event by triggering a converge.

## Run it

```sh
./demonstration/demonstration.sh          # bring the stack up and run the scenario
./demonstration/demonstration.sh down     # tear everything down
```

The script stands up NATS, postgres, the controlplane, and one agent. It seeds
the org, reactor, and desired state (see below), then kills traefik and watches
it come back. Expected output ends with:

```
 KILLING traefik (simulating a crash) — nobody is watching...
   -> traefik is DOWN
   -> watching for the self-heal loop...

   *** traefik RECOVERED, hands-free, in 895 ms ***

==> what the controlplane did (the reactor firing):
controlplane-1  | Reactor "traefik-heal" converging demonstration-agent on beacon.service_down
```

## What's configured

Just two things, seeded in `demonstration/seed.sql`. (Creating an org normally
goes through GitHub login; SQL keeps the stack self-contained.)

**The reactor** — when any beacon reports a service down, re-converge that agent:

```sql
INSERT INTO reactors (organisation_id, name, category, event, action)
VALUES (…, 'traefik-heal', 'beacon', 'service_down', 'converge');
```

**The agent's desired state** — traefik must run, and a beacon checks it every
second:

```json
{
  "services": [{ "name": "traefik", "ensure": "running" }],
  "beacons":  [{ "name": "traefik-watch", "type": "service", "service": "traefik", "interval": 1 }]
}
```

When the agent registers, it converges to this: traefik starts, and the beacon
arms with a baseline of "running". Killing traefik flips the beacon on its next
poll — and that kicks off the whole loop above.

## About the numbers

Recovery time is the **beacon poll interval** (1 second here) plus a small
pipeline (event → reactor → converge → restart, tens of milliseconds). So a kill
that lands just before a poll heals in well under a second; one that lands just
after a poll waits nearly a full interval. Measured recoveries ranged from
~60 ms to ~1.2 s. Lower `interval` for faster detection, at the cost of more
polling.

The "traefik" here is a stand-in daemon, so the stack stays self-contained and
fast. Any real service managed by systemd, OpenRC, or SysV heals identically —
the agent only ever runs `service <name> status` / `start`.

## Generic testing

The same stack works as a throwaway local playground. Bring it up without the
scripted kill and drive it yourself:

```sh
./demonstration/demonstration.sh up      # seed + start, then leave it running
./demonstration/demonstration.sh down    # tear everything down
```

Authentication is on (postgres mode, closest to production), but the stack
enables **username/password login** so the CLI doesn't need GitHub OAuth. The
seed provisions an owner (`admin` / `admin`, from `BASIC_AUTH_USER` /
`BASIC_AUTH_PASSWORD` on the controlplane), so `konfig login` lands you in the
seeded org with the demonstration agent already enrolled:

```sh
konfig login --endpoint http://localhost:8080 --user admin --password admin
konfig agents
konfig run --agent demonstration-agent ping
konfig apply -f my-config.hcl --agent demonstration-agent
```

`login` saves the token and endpoint to `~/.config/konfig/config.json`, so
later commands need neither flag. To point at a controlplane on a fresh org
instead of the seeded one, log in with any other username — a first login
provisions its own personal org.

> Basic-auth login is a controlplane feature, not demonstration-only: set
> `BASIC_AUTH_USER` and `BASIC_AUTH_PASSWORD` on any postgres-backed
> controlplane to expose `POST /authentication/login`. Leave them unset (the
> default) and only GitHub OAuth is available.

For a **no-auth** fleet across Debian/Alpine/Fedora, see the
[multi-distro harness](../demonstration/distros/README.md) instead — it runs the
controlplane in memory mode, so the CLI needs no login at all.
