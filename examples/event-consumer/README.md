# consuming the event stream

konfig has no returner plugin system, deliberately. salt needs one because its
event bus is not something you can point a consumer at; konfig's is. every fleet
fact — an agent going offline, a converge result, a beacon firing, a git sync
failing — is published on nats as `events.<org>.<category>.<name>`, and
jetstream keeps a short history of it. "write a returner, in-tree, in go, and
redeploy the agent" is replaced by "subscribe".

`main.go` is the subscription, end to end: connect, scope to a tenant, decode,
act, ack, drain. the only part you replace is `handle`. everything else is the
connection management you would otherwise have to get right yourself, and the
comments say why each option is there.

## run it against the dev stack

the bus authenticates with a password, so the consumer needs one. `make env`
writes it into `.env`, and `make stack.up` publishes nats on `localhost:4222`.

```sh
make env          # writes NATS_CONTROLPLANE_PASSWORD into .env, once
make stack.up
set -a; source .env; set +a

go run ./examples/event-consumer
```

it prints one line per event — timestamp, organisation, `category.name`, agent,
and the event's data:

```
2026-09-15T19:54:16+02:00  00000000-0000-0000-0000-0000000000e1  agent.online    web-01    
2026-09-15T19:54:19+02:00  00000000-0000-0000-0000-0000000000e1  state.result    web-01    error= result=applied status=completed
```

nothing happening is normal on an idle fleet. make something happen:

```sh
konfig run --fact role=edge command 'uptime'      # job.returned, one per agent
konfig apply -f config.hcl --agent <agent-id>     # state.result
```

the flags, all optional:

| flag | what it does |
| ---- | ------------ |
| `-nats` | server url; may carry the credentials as `nats://user:password@host:4222` (`NATS_URL`) |
| `-user` / `-password` | the bus credential (`NATS_USER`, `NATS_PASSWORD`, `NATS_CONTROLPLANE_PASSWORD`) |
| `-org` | scope to one organisation. the seeded dev org is `00000000-0000-0000-0000-0000000000e1` |
| `-subject` | a raw subject, overriding `-org`, for anything the grammar can express |
| `-durable` | a jetstream durable name, so a restart resumes where it stopped |

## which credential

**the controlplane user.** it is the only one that can read the stream.

`packaging/nats/nats.conf` gives the bus two users with subject permissions,
because it previously had one shared token and no permissions at all — so any
managed host could read every organisation's fleet activity and publish desired
state to any other host. the split is what closed that:

| user | may |
| ---- | --- |
| `controlplane` | everything: publish, subscribe, jetstream |
| `agent` | publish to `controlplane`, `artifacts.get`, `agents.enrol`; subscribe to `agent.>` and `_INBOX.>` |

the agent user cannot subscribe to `events.>` **on purpose**, and it cannot
reach jetstream either. that refusal is asynchronous in nats: `Subscribe`
returns no error and the broker refuses afterwards, so a consumer wired up with
the agent credential connects, logs that it is consuming, and then receives
nothing forever. the error handler in `main.go` exists to make that one line of
output rather than a silent afternoon.

`NATS_TOKEN` is gone. a token is not a credential this broker can accept — it is
refused at connect with `Authorization Violation`, which explains nothing — so
the example says so explicitly when it finds the variable still set.

## the subject is the filter

narrowing the subject is how a consumer takes one organisation, one category, or
one event without decoding and discarding the rest:

```
events.>                        every event, every organisation
events.<org-uuid>.>             one organisation            (-org)
events.none.>                   the org token events carry when auth is off
events.*.beacon.>               every beacon firing
events.*.state.result           every converge result
events.*.inventory.collected    a host's package inventory landing
events.*.config.sync_failed     the one an on-call channel wants
```

the categories and their events are the closed set in `pkg/events/catalogue.go`,
which is also what `konfig validate` checks a reactor pattern against. the
payload is `pkg/types/event.go`: `id`, `org_id`, `category`, `name`, `agent_id`,
a free-form `data` map, and `timestamp`.

**on a multi-tenant deployment, `events.>` is a subscription to other people's
fleets.** pass `-org`. filtering after decoding costs the broker work it could
have skipped, and more importantly it means the consumer has to hold a
credential that can read all of it.

## durable or live

without `-durable` the subscription is live-only: anything emitted while the
process was down is gone. with it, jetstream remembers how far the consumer got
and redelivers from there, starting at the beginning of the stream on the first
run rather than at "new" — a durable consumer that starts at "new" silently
skips the entire backlog and reads as "nothing is happening" instead of as a
cold start.

two properties of that stream matter before anything depends on it:

- **it is bounded and in memory**: 10,000 messages or 24 hours, whichever comes
  first, and a controlplane restart empties it (`pkg/messagebus`). a durable
  consumer that was down longer than that has missed events and cannot know it.
- **events are dropped, not queued, when the publisher is behind.** backpressure
  on a notification stream must never become backpressure on the fleet's ingest,
  so the controlplane drops and logs. the same is true at this end: a handler
  that cannot keep up hits nats' slow-consumer path and loses messages, which is
  why the error handler reports it.

both are the right trade for a notification stream and the wrong one for a
ledger. if what you are building must not miss anything, the audit log in
postgres is the durable record and this is how you find out quickly.

## what a real consumer does differently

- **its own credential, not the controlplane's.** the controlplane user is the
  bus superuser; handing it to a sink gives that sink the ability to publish
  desired state to every host. add a third user in `packaging/nats/nats.conf`
  that can only read one organisation's events:

  ```
  CONSUMER = {
    publish: {
      allow: [
        "$JS.API.STREAM.NAMES",   # the subject -> stream lookup js.Subscribe does
        "$JS.API.CONSUMER.>",     # creating and resuming the durable
        "$JS.ACK.>"               # the acks; drop all three if you run live-only
      ]
    }
    subscribe: { allow: ["events.<org-uuid>.>", "_INBOX.>"] }
  }
  ```

  then the subject permission enforces the tenancy that `-org` only expresses:
  that user reads its own organisation live or durably, and `events.>` is
  refused. `_INBOX.>` is there because a push consumer is delivered to an inbox,
  and it is the same fleet-wide inbox subscription the agent user has — per-host
  inbox scoping needs nats auth callout, which is the open item named at the top
  of `nats.conf`.

- **treats delivery as at-least-once.** a durable consumer redelivers anything
  un-acked when it stopped, so the same event arrives twice after a crash or an
  ack-wait timeout. `event.id` is a uuid per event — use it as the idempotency
  key on whatever you write.

- **acks after the work, and keeps the work short.** `handle` acks in a `defer`
  so a crash mid-write redelivers rather than losing the event, which is the
  whole reason `ManualAck` is set. that only holds if the work is actually done
  before the function returns — and a handler doing seconds of work per event is
  also the handler that becomes a slow consumer. anything slow belongs behind a
  queue this handler writes to.

- **separates the handler from the transport.** here they are one file because
  the file is the documentation. in yours, `handle` should call something with
  its own tests that never sees a `*nats.Msg`.

- **is supervised.** the connection retries forever with jitter, but a
  connection that closes for good — a credential the server rejects twice, say —
  exits non-zero so something restarts it. do not run this under a supervisor
  that treats exit as success.

this example deliberately does none of that. it prints to stdout, dedupes
nothing, retries nothing, and has no dead-letter path. it is the connection
handling, correct, with an obvious hole labelled `handle`.
