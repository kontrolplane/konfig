# Events

konfig has three pieces that fit together into one story:

- an **event** is a fact the controlplane publishes about the fleet: "an agent
  went offline", "a job returned", "a beacon fired".
- a **beacon** is an agent-side watcher you configure. When something changes on
  the agent (a file changed, a service went down, disk got full), it emits an
  event.
- a **reactor** is a rule on the controlplane: "when an event matches this
  pattern, do this action"; re-converge the agent, run a function, or call a
  webhook.

Chained together they self-heal the fleet: a beacon notices something → it
emits an event → a reactor reacts. No human in the loop. See the
[self-healing demonstration](demonstration.md) for a runnable end-to-end example.

The rest of this page covers each piece in turn: the event stream, then
beacons, then reactors.

## The event stream

The controlplane publishes every event on NATS. Each event lands on a subject
of the form:

```
events.<org>.<category>.<name>
```

- `<org>` is the organisation id, or `none` when authentication is off.
- `<category>.<name>` names the event (see the catalogue below).

Consumers never talk to NATS directly. The controlplane re-exposes the stream
over Server-Sent Events at `GET /events/stream`, scoped to the caller's
organisation (the whole fleet when auth is disabled). The CLI and web client
both read that endpoint.

### Event catalogue

| Category | Name | Emitted when | Notable data |
|----------|------|--------------|--------------|
| `agent` | `registered` | an agent registers (first contact / reconnect) | `name`, `facts` |
| `agent` | `online` | an offline agent resumes heartbeating | - |
| `agent` | `offline` | an agent misses heartbeats past the liveness cutoff | - |
| `agent` | `deregistered` | an agent is deleted from the fleet | - |
| `job` | `returned` | a fan-out job task returns (or an offline target is recorded) | `job_id`, `status`, `result`, `error` |
| `state` | `result` | a state run (converge) completes on an agent | `status`, `result`, `error` |
| `beacon` | `agent_booted` | an agent process starts | - |
| `beacon` | `file_changed` | a watched file's size or mtime changed | `path`, `beacon` |
| `beacon` | `service_down` / `service_up` | a watched service stopped / recovered | `service`, `beacon` |
| `beacon` | `disk_high` | a watched mountpoint crossed its usage threshold | `mountpoint`, `used_percent`, `threshold`, `beacon` |

The `beacon` events start life on the agent (see [beacons](#beacons)). The
controlplane authorises them by the agent's org token and republishes them on
the org's events subject.

### Tailing events

```sh
konfig events                                    # live, human-readable
konfig events -o json | jq 'select(.category == "job")'
```

The human view is one line per event: time, `category.name`, the agent, and a
status where the event carries one. `-o json` emits one raw event object per
line for piping.

### Event shape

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

### Delivery semantics

The live tail is **best-effort**: a consumer that falls behind drops events
rather than blocking the controlplane. On top of that, when the NATS server has
JetStream the controlplane keeps a bounded backlog (an `EVENTS` stream) so a new
consumer can replay recent history before tailing live. Request it with
`?history=N` on the stream: `GET /events/stream?history=100` sends the last 100
matching events (oldest first) and then continues live. The web events page uses
this to open with context; the CLI tail stays live-only. Without JetStream the
`?history` parameter is a no-op and events are live-only, the previous
behaviour.

So use events for *reacting* to change and for a recent-history view, not as the
system of record. For the durable view of a fan-out, read the job report
(`GET /jobs/{id}`), which is derived from stored tasks.

> Bounded by NATS `max_payload` (1 MB) like every other subject. The backlog is
> memory-backed and bounded (recent events, capped in count and age), so it
> survives a controlplane restart but not a NATS restart; a file-backed stream
> with a volume is the upgrade path if history must outlive the message bus.

## Beacons

A **beacon** is an agent-side watcher: the thing that turns a change on the
agent into an event. You configure it through the same desired-state channel as
resources: a `beacon` block in an HCL document (see
[Configuration](configuration.md#beacon)).

The agent polls each beacon and emits an event only on a *transition*
(edge-triggered). A condition that keeps holding does not re-fire every poll,
and a fresh agent does not flood events for conditions that were already true at
startup.

Beacon types:

- **`file`**: watches a path; fires `file_changed` when its size or mtime
  changes (including appearing or vanishing).
- **`service`**: watches a service; fires `service_down` when it stops and
  `service_up` when it recovers.
- **`disk`**: watches a mountpoint; fires `disk_high` when usage crosses
  `threshold` percent.

Each beacon polls every `interval` seconds (default 10). The automatic
`agent_booted` beacon fires once when the agent starts.

## Reactors

A **reactor** is the automated other half of the stream: an org-scoped rule
that runs an action when an event matches its pattern. Reactors are declared as
`reactor` blocks in the config repo's `konfig.hcl` and reconciled on sync (see
[git source](file-store.md#git-source-config-as-code)); `konfig reactors`, the
API, and the web client list them. They run on the controlplane and exist only
in auth mode.

A reactor matches on `category` and `event`. An empty field is a wildcard, so a
reactor can target one specific event (`beacon.service_down`) or a whole
category (`beacon.*`). When an event matches, the action runs against the agent
the event names:

| Action | Effect |
|--------|--------|
| `converge` | Re-converge the agent: re-apply its desired state (restores a stopped service, a changed file, …) |
| `run` | Run a function (`ping`, `command`, `package`, `service`, `file`) against the agent |
| `webhook` | POST the event JSON to a URL |

```hcl
# konfig.hcl

# traefik dies anywhere → re-converge that agent → traefik restarted, hands-free
reactor "traefik-heal" {
  category = "beacon"
  event    = "service_down"
  action   = "converge"
}

# forward every job return to an external endpoint
reactor "notify" {
  category    = "job"
  event       = "returned"
  action      = "webhook"
  webhook_url = "https://example.com/hook"
}
```

That first example is the whole self-healing loop in one line: the beacon fires
`beacon.service_down`, the reactor matches it, and `converge` puts the service
back, no human in the loop. See the [self-healing demonstration](demonstration.md) for the full
walkthrough.

**Loop safety.** `converge` and `run` actions are debounced per reactor+agent
(a 5-second cooldown). This stops a misconfigured reactor from spinning into a
runaway loop, for example one that converges on a `state.result`, which itself
produces a `state.result`. Webhooks are not debounced (they do not generate
konfig events).

> ponytail: reactors match on `category`/`event` only, not on event `data`, and
> a `run`/`converge` action targets the event's own agent. Data-field matching
> and selector-targeted actions are the upgrade path if a real need appears.
