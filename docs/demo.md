# Flagship demo: hands-free self-healing

A service crashes. Nobody is watching. konfig notices on its own and brings it
back — in about a second, with no human in the loop.

That is the whole demo: watch a service die, then watch konfig heal it by itself.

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

Three moving parts do the work, and none of them are demo-specific:

- a [beacon](events.md#beacons) watches the service and reports when it stops.
- a [fleet event](events.md) carries that report across the fleet.
- a [reactor](events.md#reactors) reacts to the event by triggering a converge.

## Run it

```sh
./demo/demo.sh          # bring the stack up and run the scenario
./demo/demo.sh down     # tear everything down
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
controlplane-1  | Reactor "traefik-heal" converging demo-agent on beacon.service_down
```

## What's configured

Just two things, seeded in `demo/seed.sql`. (Creating an org normally goes
through GitHub login; SQL keeps the demo self-contained.)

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

The "traefik" here is a stand-in daemon, so the demo stays self-contained and
fast. Any real service managed by systemd, OpenRC, or SysV heals identically —
the agent only ever runs `service <name> status` / `start`.
