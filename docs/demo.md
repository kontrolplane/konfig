# Flagship demo: hands-free self-healing

A service dies. Nobody is watching. konfig notices and brings it back — in about
a second, with no human in the loop.

```
beacon (on the agent) sees traefik stop
   └─▶ beacon.service_down event  (published on the fleet event stream)
        └─▶ reactor matches the event, re-converges the agent
             └─▶ desired state says traefik must run → agent restarts it
```

Every piece is a phase-5 feature doing its normal job: a [beacon](events.md#beacons)
watches the service, the controlplane turns its report into a
[fleet event](events.md), and a [reactor](events.md#reactors) turns that event
into a converge. Nothing in the loop is demo-specific.

## Run it

```sh
./demo/demo.sh          # bring the stack up and run the scenario
./demo/demo.sh down     # tear everything down
```

The script stands up NATS, postgres, the controlplane, and one agent, seeds the
org + reactor + desired state (see below), then kills traefik and watches it
come back. Expected output ends with:

```
 KILLING traefik (simulating a crash) — nobody is watching...
   -> traefik is DOWN
   -> watching for the self-heal loop...

   *** traefik RECOVERED, hands-free, in 895 ms ***

==> what the controlplane did (the reactor firing):
controlplane-1  | Reactor "traefik-heal" converging demo-agent on beacon.service_down
```

## What's configured

Two things, seeded in `demo/seed.sql` (creating an org normally goes through
GitHub login; SQL keeps the demo self-contained):

**The reactor** — when any beacon reports a service down, re-converge that agent:

```sql
INSERT INTO reactors (organisation_id, name, category, event, action)
VALUES (…, 'traefik-heal', 'beacon', 'service_down', 'converge');
```

**The agent's desired state** — traefik must run, and a beacon watches it every
second:

```json
{
  "services": [{ "name": "traefik", "ensure": "running" }],
  "beacons":  [{ "name": "traefik-watch", "type": "service", "service": "traefik", "interval": 1 }]
}
```

On registration the agent converges to this: traefik starts and the beacon arms
with a baseline of "running". Killing traefik flips the beacon on its next poll,
which sets the whole loop in motion.

## About the numbers

Recovery is bounded by the **beacon poll interval** (1 second here) plus a small
pipeline (event → reactor → converge → restart, tens of milliseconds). So a kill
landing just before a poll heals in well under a second; one landing just after
a poll waits nearly a full interval. Measured recoveries ranged from ~60 ms to
~1.2 s; tighten `interval` for faster detection at the cost of more polling.

The "traefik" here is a stand-in daemon so the demo is self-contained and fast;
any real service managed by systemd, OpenRC, or SysV heals identically — the
agent only ever runs `service <name> status` / `start`.
