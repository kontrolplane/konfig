# Events

The controlplane publishes a stream of **fleet events** — facts about what is
happening across the fleet — on NATS. Events are what `konfig events` tails,
what the web client's live view shows, and (from phase 5 onward) what reactors
match against to drive automated responses.

## The stream

Every event is published on a NATS subject of the form:

```
events.<org>.<category>.<name>
```

- `<org>` is the organisation id, or `none` when authentication is off.
- `<category>.<name>` names the event (see the catalogue below).

Consumers never talk to NATS directly. The controlplane exposes the stream over
Server-Sent Events at `GET /events/stream`, scoped to the caller's organisation
(the whole fleet when auth is disabled). The CLI and web client both read that
endpoint.

## Event catalogue

| Category | Name | Emitted when | Notable data |
|----------|------|--------------|--------------|
| `agent` | `registered` | an agent registers (first contact / reconnect) | `name`, `facts` |
| `agent` | `online` | an offline agent resumes heartbeating | — |
| `agent` | `offline` | an agent misses heartbeats past the liveness cutoff | — |
| `agent` | `deregistered` | an agent is deleted from the fleet | — |
| `job` | `returned` | a fan-out job task returns (or an offline target is recorded) | `job_id`, `status`, `result`, `error` |
| `state` | `result` | a state run (converge) completes on an agent | `status`, `result`, `error` |
| `beacon` | `agent_booted` | an agent process starts | — |
| `beacon` | `file_changed` | a watched file's size or mtime changed | `path`, `beacon` |
| `beacon` | `service_down` / `service_up` | a watched service stopped / recovered | `service`, `beacon` |
| `beacon` | `disk_high` | a watched mountpoint crossed its usage threshold | `mountpoint`, `used_percent`, `threshold`, `beacon` |

Beacon events originate on the agent (see [Beacons](#beacons)); the controlplane
authorises them by the agent's org token and republishes them on the org's
events subject.

## Beacons

A **beacon** is an agent-side watcher, configured through the same
desired-state channel as resources (a `beacon` block in an HCL document — see
[Configuration](configuration.md#beacons)). The agent polls each beacon and
emits an event only on a *transition* (edge-triggered), so a condition that
holds does not re-fire every poll, and a fresh agent does not flood events for
conditions that were already true at startup.

Beacon types:

- **`file`** — watches a path; fires `file_changed` when its size or mtime
  changes (including appearing or vanishing).
- **`service`** — watches a service; fires `service_down` when it stops and
  `service_up` when it recovers.
- **`disk`** — watches a mountpoint; fires `disk_high` when usage crosses
  `threshold` percent.

Each beacon polls every `interval` seconds (default 10). The automatic
`agent_booted` beacon fires once when the agent starts.

## Tailing events

```sh
konfig events                                    # live, human-readable
konfig events -o json | jq 'select(.category == "job")'
```

The human view is one line per event: time, `category.name`, the agent, and a
status where the event carries one. `-o json` emits one raw event object per
line for piping.

## Event shape

```json
{
  "id": "…",
  "org_id": "…",
  "category": "job",
  "name": "returned",
  "agent_id": "web-1",
  "data": { "job_id": "…", "status": "completed", "result": "pong" },
  "timestamp": "2026-07-11T18:38:09Z"
}
```

## Reactors

A **reactor** is an org-scoped rule that fires an action when an event matches
its pattern — the automated other half of the event stream. Reactors are
managed via the API (`/reactors`), the CLI (`konfig reactors`), and the web
client; they run on the controlplane and exist only in auth mode.

A reactor matches on `category` and `event`; an empty field is a wildcard, so a
reactor can target one specific event (`beacon.service_down`) or a whole
category (`beacon.*`). When an event matches, the action runs against the agent
the event names:

| Action | Effect |
|--------|--------|
| `converge` | Re-converge the agent — re-apply its desired state (restores a stopped service, a changed file, …) |
| `run` | Run a function (`ping`, `command`, `package`, `service`, `file`) against the agent |
| `webhook` | POST the event JSON to a URL |

```sh
# traefik dies anywhere → re-converge that agent → traefik restarted, hands-free
konfig reactors add traefik-heal --on beacon.service_down --action converge

# forward every job failure to an external endpoint
konfig reactors add notify --on job.returned --action webhook --webhook https://example.com/hook
```

These three pieces — beacon, event, reactor — compose into hands-free
self-healing: a service crash detected and repaired with no human in the loop.
See the [self-healing demo](demo.md) for a runnable end-to-end example.

**Loop safety.** `converge` and `run` actions are debounced per reactor+agent
(a 5-second cooldown), so a misconfigured reactor — for example one that
converges on a `state.result`, which itself produces a `state.result` — cannot
spin into a runaway loop. Webhooks are not debounced (they do not generate
konfig events).

> ponytail: reactors match on `category`/`event` only, not on event `data`, and
> a `run`/`converge` action targets the event's own agent. Data-field matching
> and selector-targeted actions are the upgrade path if a real need appears.

## Delivery semantics

The event stream is **best-effort and live-only**: it carries events that occur
while a consumer is connected, with no replay or backlog. A consumer that falls
behind drops events rather than blocking the controlplane. For the
system-of-record view of a fan-out, read the job report (`GET /jobs/{id}`),
which is derived from stored tasks; use events for reacting to change, not for
audit.

> Bounded by NATS `max_payload` (1 MB) like every other subject. If durable
> replay is ever needed, a JetStream stream over `events.>` is the upgrade path.
